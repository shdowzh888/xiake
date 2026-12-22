// opencodeConfig 单测：只操作临时文件，绝不碰用户真实的 ~/.config/opencode/opencode.jsonc
const fs = require('fs')
const os = require('os')
const path = require('path')
const { parse } = require('jsonc-parser')
// describe / it / expect 等由 vite.config.ts 的 test.globals 注入（vitest 不允许 CJS require 自身）
const cfg = require('./opencodeConfig.cjs')

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xiake-ocfg-'))
let cfgPath = ''

// 模拟用户自己维护的配置：有注释、有手写 provider、有与 provider 无关的键
const USER_FILE = [
  '{',
  '  // 顶层注释：默认模型',
  '  "model": "openai/gpt-4o",',
  '  "provider": {',
  '    // OpenAI 是我手写的',
  '    "openai": {',
  '      "npm": "@ai-sdk/openai", // 不许动',
  '      "options": { "baseURL": "https://my-proxy.example/v1" },',
  '      "models": {',
  '        "gpt-4o": { "name": "GPT-4o", "limit": { "context": 128000, "output": 16384 } }',
  '      }',
  '    },',
  '    // 这是给 opencode CLI 用的，与暇客无关',
  '    "my-proxy": {',
  '      "npm": "@ai-sdk/openai-compatible",',
  '      "options": { "apiKey": "user-own-key" }',
  '    }',
  '  },',
  '  "mcp": {',
  '    "websearch": { "type": "remote", "url": "https://mcp.example.com/mcp" }',
  '  }',
  '}',
  '',
].join('\n')

const USER_COMMENTS = ['顶层注释：默认模型', 'OpenAI 是我手写的', '不许动', '这是给 opencode CLI 用的，与暇客无关']

function write(text) {
  fs.writeFileSync(cfgPath, text, 'utf-8')
}
function read() {
  return fs.readFileSync(cfgPath, 'utf-8')
}
// 读回并断言是合法 JSONC，返回解析结果
function data(text) {
  const errors = []
  const d = parse(text === undefined ? read() : text, errors, { allowTrailingComma: true })
  expect(errors).toHaveLength(0)
  return d
}
function sync(keys, params, modelsByProvider, store) {
  return cfg.syncProviderConfig(keys, params, modelsByProvider, cfgPath, store || cfg.memoryStore())
}

beforeEach(() => {
  cfgPath = path.join(tmpRoot, 'opencode-' + Math.random().toString(36).slice(2) + '.jsonc')
})

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('凭据同步', () => {
  it('文件不存在：创建自持式 provider 定义，baseURL 按内置表兜底', () => {
    expect(fs.existsSync(cfgPath)).toBe(false)
    const r = sync({ deepseek: 'sk-1' })
    expect(r).toEqual({ ok: true, changed: true })
    expect(data().provider.deepseek).toEqual({
      npm: '@ai-sdk/openai-compatible',
      name: 'deepseek',
      options: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-1' },
      models: {},
    })
  })

  it('只改 apiKey：全文注释与其余键原样保留', () => {
    write(USER_FILE)
    const r = sync({ openai: 'sk-new' })
    expect(r).toEqual({ ok: true, changed: true })
    const text = read()
    for (const c of USER_COMMENTS) expect(text).toContain(c)
    const d = data(text)
    // 已有定义只合并 apiKey：npm / baseURL / models 都是用户写的，不覆盖
    expect(d.provider.openai).toEqual({
      npm: '@ai-sdk/openai',
      options: { baseURL: 'https://my-proxy.example/v1', apiKey: 'sk-new' },
      models: { 'gpt-4o': { name: 'GPT-4o', limit: { context: 128000, output: 16384 } } },
    })
    // 与本次同步无关的 provider 和键一个字节都不动
    expect(d.provider['my-proxy'].options.apiKey).toBe('user-own-key')
    expect(d.model).toBe('openai/gpt-4o')
    expect(d.mcp.websearch.url).toBe('https://mcp.example.com/mcp')
    expect(text).toContain('"my-proxy": {')
  })

  it('最小改动：一次 apiKey 变化只产出一个改动点', () => {
    write(USER_FILE)
    sync({ openai: 'sk-new' })
    const before = data()
    const after = cfg.planConfig(before, { openai: 'sk-other' }, null, null, cfg.memoryStore())
    const changes = []
    cfg.collectChanges([], before, after, changes)
    expect(changes.map((c) => c[0])).toEqual([['provider', 'openai', 'options', 'apiKey']])
  })

  it('无实际变化不写盘（幂等）', () => {
    const store = cfg.memoryStore()
    sync({ openai: 'sk-1' }, null, null, store)
    const first = read()
    const stat = fs.statSync(cfgPath)
    const r = sync({ openai: 'sk-1' }, null, null, store)
    expect(r).toEqual({ ok: true, changed: false })
    expect(read()).toBe(first)
    expect(fs.statSync(cfgPath).mtimeMs).toBe(stat.mtimeMs)
  })

  it('Key 移除后只清理自己记过账的 provider', () => {
    const store = cfg.memoryStore()
    write(USER_FILE)
    sync({ openai: 'sk-1', 'my-proxy': 'sk-2' }, null, null, store)
    // 用户在设置页删掉了 openai 的 Key：摘掉 openai 的 apiKey，仍在名单里的 my-proxy 不动
    const r = sync({ 'my-proxy': 'sk-2' }, null, null, store)
    expect(r).toEqual({ ok: true, changed: true })
    const d = data()
    expect(d.provider.openai.options).toEqual({ baseURL: 'https://my-proxy.example/v1' })
    expect(d.provider['my-proxy'].options.apiKey).toBe('sk-2')
  })

  it('记账清理覆盖顶层 apiKey 与 options.apiKey 两种写法', () => {
    const store = cfg.memoryStore()
    write(
      '{\n  "provider": {\n    "old": { "apiKey": "sk-old", "options": { "baseURL": "https://old.example/v1" } }\n  }\n}\n',
    )
    sync({ old: 'sk-1' }, null, null, store)
    sync({}, null, null, store)
    expect(data().provider.old).toEqual({ options: { baseURL: 'https://old.example/v1' } })
  })

  it('空白 Key 跳过，不创建 provider', () => {
    const r = sync({ deepseek: '   ' })
    expect(r).toEqual({ ok: true, changed: false })
    expect(fs.existsSync(cfgPath)).toBe(false)
  })

  it('provider 不是对象：有内容才整体替换，其余键保留', () => {
    write('{\n  // 别丢\n  "model": "x",\n  "provider": null\n}\n')
    expect(sync({ deepseek: '   ' })).toEqual({ ok: true, changed: false })
    expect(sync({ deepseek: 'sk-1' })).toEqual({ ok: true, changed: true })
    const text = read()
    expect(text).toContain('别丢')
    const d = data(text)
    expect(d.model).toBe('x')
    expect(Object.keys(d.provider)).toEqual(['deepseek'])
    expect(d.provider.deepseek.options.apiKey).toBe('sk-1')
  })

  it('非法 JSONC：放弃写入并返回错误，文件原样', () => {
    write('{ "provider": { "a": 1, } } }')
    const r = sync({ openai: 'sk-1' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不是合法 JSONC')
    expect(read()).toBe('{ "provider": { "a": 1, } } }')
  })

  it('根节点不是对象：放弃写入', () => {
    write('[1, 2]')
    const r = sync({ openai: 'sk-1' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('根节点')
    expect(read()).toBe('[1, 2]')
  })

  it('空文件按 {} 起步', () => {
    write('')
    const r = sync({ deepseek: 'sk-1' })
    expect(r).toEqual({ ok: true, changed: true })
    expect(data().provider.deepseek.options.apiKey).toBe('sk-1')
  })

  it('CRLF 文件保持 CRLF', () => {
    write(USER_FILE.replace(/\n/g, '\r\n'))
    sync({ openai: 'sk-1' })
    expect(read()).not.toMatch(/(^|[^\r])\n/)
    expect(data().provider.openai.options.apiKey).toBe('sk-1')
  })
})

describe('模型参数', () => {
  it('baseURL 写入后再清空则摘除', () => {
    write(USER_FILE)
    sync(null, { openai: { baseURL: 'https://new.example/v1' } })
    expect(data().provider.openai.options.baseURL).toBe('https://new.example/v1')
    sync(null, { openai: { baseURL: '' } })
    expect(data().provider.openai.options).toEqual({})
  })

  it('面板清空字段传 undefined（而非空串）时同样摘除 baseURL / limit', () => {
    write(USER_FILE)
    sync(null, { openai: { baseURL: 'https://new.example/v1', limit: { context: 200000, output: 8192 } } }, { openai: ['gpt-4o'] })
    expect(data().provider.openai.options.baseURL).toBe('https://new.example/v1')
    expect(data().provider.openai.models['gpt-4o'].limit).toEqual({ context: 200000, output: 8192 })

    sync(null, { openai: { baseURL: undefined, limit: undefined } }, { openai: ['gpt-4o'] })
    expect(data().provider.openai.options.baseURL).toBeUndefined()
    expect(data().provider.openai.models['gpt-4o'].limit).toBeUndefined()
  })

  it('采样参数写入与摘除；limit 成对才写，缺一不写', () => {
    write(USER_FILE)
    const params = {
      openai: { temperature: 0.5, maxTokens: 4096, topP: 0.9, limit: { context: 200000, output: 8192 } },
    }
    sync(null, params, { openai: ['gpt-4o'] })
    expect(data().provider.openai.models['gpt-4o']).toEqual({
      name: 'GPT-4o',
      limit: { context: 200000, output: 8192 },
      options: { temperature: 0.5, maxTokens: 4096, topP: 0.9 },
    })
    // 清空采样参数 → options 清空；limit 不成对 → 摘除
    sync(null, { openai: { limit: { context: 1000 } } }, { openai: ['gpt-4o'] })
    expect(data().provider.openai.models['gpt-4o']).toEqual({ name: 'GPT-4o', options: {} })
  })

  it('自定义模型：新增写 name，删除时只摘掉自己记过的条目', () => {
    const store = cfg.memoryStore()
    write(USER_FILE)
    sync(null, { openai: { customModels: [{ id: 'my-model', name: 'My Model' }] } }, null, store)
    expect(data().provider.openai.models['my-model']).toEqual({ name: 'My Model' })
    sync(null, { openai: { customModels: [] } }, null, store)
    const d = data()
    expect(d.provider.openai.models['my-model']).toBeUndefined()
    expect(d.provider.openai.models['gpt-4o'].name).toBe('GPT-4o')
    expect(store.state.custom.openai).toEqual([])
  })

  it('参数面板没涉及到的 provider 与注释不动', () => {
    write(USER_FILE)
    sync(null, { openai: { temperature: 0.3 } }, { openai: ['gpt-4o'] })
    const text = read()
    for (const c of USER_COMMENTS) expect(text).toContain(c)
    expect(data(text).provider['my-proxy']).toEqual({
      npm: '@ai-sdk/openai-compatible',
      options: { apiKey: 'user-own-key' },
    })
  })

  it('新 provider 的参数：建出完整骨架，baseURL 不兜底', () => {
    sync({ volc: 'sk-1' }, { volc: { baseURL: 'https://ark.example/api/v3', temperature: 0.2 } }, { volc: ['doubao'] })
    expect(data().provider.volc).toEqual({
      npm: '@ai-sdk/openai-compatible',
      name: 'volc',
      options: { baseURL: 'https://ark.example/api/v3', apiKey: 'sk-1' },
      models: { doubao: { options: { temperature: 0.2 } } },
    })
  })
})

describe('显式删除内核凭据', () => {
  it('应用没记过账的 provider 也能删（顶层 apiKey 与 options.apiKey 两种写法）', () => {
    write(USER_FILE)
    const r = cfg.removeProviderCredential('my-proxy', cfgPath)
    expect(r).toEqual({ ok: true, changed: true })
    const text = read()
    // 注释与其余字段一个字节都不动，只摘 apiKey
    for (const c of USER_COMMENTS) expect(text).toContain(c)
    expect(data(text).provider['my-proxy']).toEqual({
      npm: '@ai-sdk/openai-compatible',
      options: {},
    })
    expect(data(text).provider.openai.options.baseURL).toBe('https://my-proxy.example/v1')
  })

  it('顶层 apiKey 写法同样摘除', () => {
    write('{ "provider": { "old": { "apiKey": "sk-old", "options": { "baseURL": "https://old.example/v1" } } } }')
    expect(cfg.removeProviderCredential('old', cfgPath)).toEqual({ ok: true, changed: true })
    expect(data().provider.old).toEqual({ options: { baseURL: 'https://old.example/v1' } })
  })

  it('本来就没有凭据 / provider 不存在：不写盘', () => {
    write(USER_FILE)
    const stat = fs.statSync(cfgPath)
    expect(cfg.removeProviderCredential('openai', cfgPath)).toEqual({ ok: true, changed: false })
    expect(cfg.removeProviderCredential('nope', cfgPath)).toEqual({ ok: true, changed: false })
    expect(fs.statSync(cfgPath).mtimeMs).toBe(stat.mtimeMs)
  })

  it('非法 JSONC：放弃写入，文件原样', () => {
    write('{ "provider": { "a": 1, } } }')
    const r = cfg.removeProviderCredential('a', cfgPath)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不是合法 JSONC')
    expect(read()).toBe('{ "provider": { "a": 1, } } }')
  })

  it('provider 名为空：直接报错', () => {
    expect(cfg.removeProviderCredential('  ', cfgPath).ok).toBe(false)
  })
})

describe('通用节点读写', () => {
  it('setNode 新增 agents 条目：注释与其余键原样保留', () => {
    write(USER_FILE)
    const r = cfg.setNode(['agents', 'reviewer'], { description: '代码审查', mode: 'subagent' }, cfgPath)
    expect(r).toEqual({ ok: true, changed: true })
    const text = read()
    for (const c of USER_COMMENTS) expect(text).toContain(c)
    const d = data(text)
    expect(d.agents.reviewer).toEqual({ description: '代码审查', mode: 'subagent' })
    expect(d.provider.openai.npm).toBe('@ai-sdk/openai')
  })

  it('setNode 删除节点', () => {
    write(USER_FILE)
    expect(cfg.setNode(['mcp', 'websearch'], undefined, cfgPath)).toEqual({ ok: true, changed: true })
    expect(data().mcp).toEqual({})
  })

  it('setNode 幂等：同值不写盘', () => {
    write(USER_FILE)
    cfg.setNode(['agents', 'a'], { mode: 'all' }, cfgPath)
    const first = read()
    const stat = fs.statSync(cfgPath)
    expect(cfg.setNode(['agents', 'a'], { mode: 'all' }, cfgPath)).toEqual({ ok: true, changed: false })
    expect(read()).toBe(first)
    expect(fs.statSync(cfgPath).mtimeMs).toBe(stat.mtimeMs)
  })

  it('setNode 路径非法：拒绝', () => {
    write(USER_FILE)
    expect(cfg.setNode([], 1, cfgPath).ok).toBe(false)
    expect(cfg.setNode(['a', ''], 1, cfgPath).ok).toBe(false)
    expect(cfg.setNode('agents', 1, cfgPath).ok).toBe(false)
  })

  it('setNode 遇到非法 JSONC / 非对象根节点：放弃写入', () => {
    write('{ oops }')
    expect(cfg.setNode(['agents', 'a'], {}, cfgPath).ok).toBe(false)
    expect(read()).toBe('{ oops }')
    write('[1, 2]')
    const r = cfg.setNode(['agents', 'a'], {}, cfgPath)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('根节点')
    expect(read()).toBe('[1, 2]')
  })

  it('readSnapshot：给出路径 / 是否存在 / 解析错误数 / 原始文本', () => {
    const missing = cfg.readSnapshot(cfgPath)
    expect(missing.exists).toBe(false)
    expect(missing.text).toBe('')
    expect(missing.data).toEqual({})
    expect(missing.parseErrors).toBe(0)
    expect(missing.path).toBe(cfgPath)
    write(USER_FILE)
    const snap = cfg.readSnapshot(cfgPath)
    expect(snap.exists).toBe(true)
    expect(snap.parseErrors).toBe(0)
    expect(snap.text).toBe(USER_FILE)
    expect(snap.data.model).toBe('openai/gpt-4o')
    write('{ "a": 1, } }')
    expect(cfg.readSnapshot(cfgPath).parseErrors).toBeGreaterThan(0)
  })

  it('writeText：合法 JSONC 整体写回，非法内容一律不落盘', () => {
    write(USER_FILE)
    const next = '{\n  // 新注释\n  "model": "openai/gpt-5"\n}\n'
    expect(cfg.writeText(next, cfgPath)).toEqual({ ok: true, changed: true })
    expect(read()).toBe(next)
    // 非法 JSONC
    const bad = cfg.writeText('{ "a": 1, } }', cfgPath)
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('不是合法 JSONC')
    expect(read()).toBe(next)
    // 根节点不是对象
    const arr = cfg.writeText('[1, 2]', cfgPath)
    expect(arr.ok).toBe(false)
    expect(arr.error).toContain('根节点')
    expect(read()).toBe(next)
    // 空内容
    expect(cfg.writeText('   ', cfgPath).ok).toBe(false)
    expect(read()).toBe(next)
  })

  it('writeText 语义无变化不写盘（只改缩进不算变化）', () => {
    write(USER_FILE)
    const stat = fs.statSync(cfgPath)
    const r = cfg.writeText(JSON.stringify(data(), null, 4), cfgPath)
    expect(r).toEqual({ ok: true, changed: false })
    expect(read()).toBe(USER_FILE)
    expect(fs.statSync(cfgPath).mtimeMs).toBe(stat.mtimeMs)
  })

  it('writeText 补尾部换行并沿用文件既有 EOL', () => {
    write(USER_FILE.replace(/\n/g, '\r\n'))
    expect(cfg.writeText('{ "model": "x" }', cfgPath)).toEqual({ ok: true, changed: true })
    expect(read()).toBe('{ "model": "x" }\r\n')
  })
})

describe('agents / commands 条目构造', () => {
  it('agent：在既有条目上合并，表单没暴露的字段保留', () => {
    const existing = { description: '旧描述', color: '#ff0000', permissions: [{ action: 'bash', resource: '*', effect: 'ask' }] }
    const built = cfg.buildAgentEntry(existing, { name: 'reviewer', description: '代码审查', mode: 'subagent', system: '只挑毛病' })
    expect(built.error).toBeUndefined()
    expect(built.name).toBe('reviewer')
    expect(built.entry).toEqual({
      description: '代码审查',
      color: '#ff0000',
      permissions: [{ action: 'bash', resource: '*', effect: 'ask' }],
      mode: 'subagent',
      system: '只挑毛病',
    })
    // 入参不改动既有对象
    expect(existing.description).toBe('旧描述')
  })

  it('agent：空值摘除字段，布尔与 steps 严格校验', () => {
    const existing = { description: 'x', mode: 'primary', hidden: true, steps: 5 }
    const built = cfg.buildAgentEntry(existing, { name: 'a', description: '  ', hidden: false, steps: '' })
    expect(built.entry).toEqual({ mode: 'primary', hidden: false })
    expect(cfg.buildAgentEntry(existing, { name: 'a', mode: 'weird' }).error).toContain('mode')
    expect(cfg.buildAgentEntry(existing, { name: 'a', hidden: 'yes' }).error).toContain('hidden')
    expect(cfg.buildAgentEntry(existing, { name: 'a', steps: 0 }).error).toContain('steps')
    expect(cfg.buildAgentEntry(existing, { name: 'a', steps: 1.5 }).error).toContain('steps')
    expect(cfg.buildAgentEntry(existing, { name: 'a', steps: 12 }).entry.steps).toBe(12)
  })

  it('名称校验：空 / 空格 / 斜杠 / 控制字符都拒绝', () => {
    for (const bad of ['', '   ', 'a b', 'a/b', 'a\\b', 'a\tb', 'a\nb']) {
      expect(cfg.buildAgentEntry({}, { name: bad }).error).toBeTruthy()
      expect(cfg.buildCommandEntry({}, { name: bad, template: 'x' }).error).toBeTruthy()
    }
    expect(cfg.buildAgentEntry({}, { name: '  reviewer  ' }).name).toBe('reviewer')
    expect(cfg.buildAgentEntry({}, { name: '代码审查' }).error).toBeUndefined()
  })

  it('command：template 必填，缺省沿用既有值', () => {
    expect(cfg.buildCommandEntry({}, { name: 'review' }).error).toContain('template')
    expect(cfg.buildCommandEntry({ template: '   ' }, { name: 'review' }).error).toContain('template')
    const built = cfg.buildCommandEntry({ template: '旧模板', agent: 'build' }, {
      name: 'review',
      description: '审查',
      agent: '',
      subagent: true,
    })
    expect(built.entry).toEqual({ template: '旧模板', description: '审查', subagent: true })
    const fresh = cfg.buildCommandEntry(undefined, { name: 'review', template: '看 $ARGUMENTS' })
    expect(fresh.entry).toEqual({ template: '看 $ARGUMENTS' })
    expect(cfg.buildCommandEntry({}, { name: 'review', template: 'x', subtask: 'yes' }).error).toContain('subtask')
  })

  it('plugins：安装不重复、移除按归一化标识、禁用用 - 前缀', () => {
    // 安装：字符串条目
    const install = cfg.buildPluginsInstall([], 'opencode-acme-plugin')
    expect(install.changed).toBe(true)
    expect(install.entries).toEqual(['opencode-acme-plugin'])

    // 同一标识不重复加（带版本也算同一个）
    const again = cfg.buildPluginsInstall(['opencode-acme-plugin@1.2.0'], 'opencode-acme-plugin')
    expect(again.changed).toBe(false)
    expect(again.entries).toEqual(['opencode-acme-plugin@1.2.0'])

    // 对象条目保留 options
    const withOpts = cfg.buildPluginsInstall([], { package: '@acme/plugin', options: { strict: true } })
    expect(withOpts.entries).toEqual([{ package: '@acme/plugin', options: { strict: true } }])

    // 移除：按归一化标识（去掉版本后缀）
    const removed = cfg.buildPluginsRemove(['name@1.0.0', 'other'], 'name')
    expect(removed.changed).toBe(true)
    expect(removed.entries).toEqual(['other'])
    expect(cfg.buildPluginsRemove(['other'], 'name').changed).toBe(false)

    // 移除时顺带清掉 '-name' 禁用条目
    expect(cfg.buildPluginsRemove(['-name', 'name'], 'name').entries).toEqual([])
    // v1 配置的 plugin 数组登记的是包名（@openviking/opencode-plugin），内核给的是 id（openviking）：
    // 只按 id 匹配会漏掉，包名也要认
    expect(cfg.buildPluginsRemove(['@openviking/opencode-plugin'], 'openviking', '@openviking/opencode-plugin').entries).toEqual([])
    expect(cfg.buildPluginsRemove(['other'], 'openviking', '@openviking/opencode-plugin').changed).toBe(false)

    // 禁用：加 '-id'；启用：去掉 '-id' 并保证有正向条目
    expect(cfg.buildPluginsEnabled(['name'], 'name', false).entries).toEqual(['name', '-name'])
    expect(cfg.buildPluginsEnabled(['name', '-name'], 'name', true).entries).toEqual(['name'])
    // 数组里本来就没有正向条目（插件来自目录自动发现）：启用只去掉 '-id'，
    // 不能补一条正向条目 —— 那会让内核去装一个同名 npm 包
    expect(cfg.buildPluginsEnabled(['-name'], 'name', true).entries).toEqual([])
    // 禁用→启用：内容变了但长度没变，必须判定为「有变化」（用长度比较会漏掉）
    const on = cfg.buildPluginsEnabled(['name'], 'name', false)
    const back = cfg.buildPluginsEnabled(on.entries, 'name', true)
    expect(back.changed).toBe(true)
    expect(back.entries).toEqual(['name'])

    // 空标识报错
    expect(cfg.buildPluginsInstall([], '').error).toBeTruthy()
    expect(cfg.buildPluginsRemove([], '').error).toBeTruthy()
    expect(cfg.buildPluginsEnabled([], '', true).error).toBeTruthy()
  })

  it('plugins：归一化插件标识（去版本后缀 / scope 前缀 / git 前缀）', () => {
    expect(cfg.normalizePluginTarget('opencode-acme-plugin')).toBe('opencode-acme-plugin')
    expect(cfg.normalizePluginTarget('opencode-acme-plugin@1.2.0')).toBe('opencode-acme-plugin')
    expect(cfg.normalizePluginTarget('@acme/plugin')).toBe('acme/plugin')
    expect(cfg.normalizePluginTarget('@acme/plugin@1.2.0')).toBe('acme/plugin')
    expect(cfg.normalizePluginTarget('github:owner/repo')).toBe('owner/repo')
    expect(cfg.normalizePluginTarget('')).toBe('')
  })

  it('嵌套对象键序不同时 syncProviderConfig 仍可正常落盘，不会误报合并结果不一致', () => {
    const store = cfg.memoryStore()
    // 故意用 output 在前、context 在后的键序
    write(JSON.stringify({
      provider: {
        deepseek: {
          npm: '@ai-sdk/openai-compatible',
          name: 'deepseek',
          options: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'old-key' },
          models: {
            'deepseek-chat': {
              options: { temperature: 0.7 },
              limit: { output: 8192, context: 65536 },
            },
          },
        },
      },
    }, null, 2))
    const r = cfg.syncProviderConfig(
      { deepseek: 'new-key' },
      { deepseek: { temperature: 0.7, limit: { context: 65536, output: 8192 } } },
      { deepseek: ['deepseek-chat'] },
      cfgPath,
      store,
    )
    expect(r.ok).toBe(true)
    expect(r.changed).toBe(true)
    const snap = cfg.readSnapshot(cfgPath)
    expect(snap.data.provider.deepseek.options.apiKey).toBe('new-key')
  })

  it('skipRemoveProviders 保护解密失败的 provider 不被误删磁盘 apiKey', () => {
    const store = cfg.memoryStore()
    store.setManagedProviders(['openai', 'deepseek'])
    write(JSON.stringify({
      provider: {
        openai: { options: { apiKey: 'keep-me' } },
        deepseek: { options: { apiKey: 'del-me' } },
      },
    }, null, 2))
    const r = cfg.syncProviderConfig({}, undefined, undefined, cfgPath, store, {
      skipRemoveProviders: ['openai'],
    })
    expect(r.ok).toBe(true)
    const snap = cfg.readSnapshot(cfgPath)
    expect(snap.data.provider.openai.options.apiKey).toBe('keep-me')
    expect(snap.data.provider.deepseek.options.apiKey).toBeUndefined()
  })

  it('writeText 仅调换键序时语义无变化不写盘；NaN 参数不破坏复核', () => {
    write('{\n  "a": 1,\n  "b": 2\n}\n')
    const r = cfg.writeText('{\n  "b": 2,\n  "a": 1\n}\n', cfgPath)
    expect(r).toEqual({ ok: true, changed: false })

    const store = cfg.memoryStore()
    const s = cfg.syncProviderConfig(
      { deepseek: 'sk-test' },
      { deepseek: { temperature: Number.NaN, topP: Number.POSITIVE_INFINITY } },
      { deepseek: ['deepseek-chat'] },
      cfgPath,
      store,
    )
    expect(s.ok).toBe(true)
  })
})
