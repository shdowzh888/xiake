// mcpConfig 单测：只操作临时文件，绝不碰用户真实的 ~/.config/opencode/opencode.jsonc
const fs = require('fs')
const os = require('os')
const path = require('path')
// describe / it / expect 等由 vite.config.ts 的 test.globals 注入（vitest 不允许 CJS require 自身）
const mcp = require('./mcpConfig.cjs')

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xiake-mcp-'))
let cfgPath = ''

const LEGACY = [
  '{',
  '  // 用户手写注释：不要动我',
  '  "model": "anthropic/claude",',
  '  "mcp": {',
  '    "websearch": {',
  '      "type": "remote",',
  '      "url": "https://mcp.example.com/mcp",',
  '      "enabled": true,',
  '      "headers": { "Authorization": "Bearer SECRET" }',
  '    },',
  '    "firecrawl": {',
  '      "type": "local",',
  '      "command": ["npx", "-y", "firecrawl-mcp"],',
  '      "enabled": false,',
  '      "environment": { "FIRECRAWL_API_KEY": "SECRET" }',
  '    }',
  '  }',
  '}',
  '',
].join('\n')

const NATIVE = [
  '{',
  '  // native 形状',
  '  "mcp": {',
  '    "servers": {',
  '      "playwright": { "type": "local", "command": ["npx", "-y", "@playwright/mcp"], "disabled": true }',
  '    }',
  '  }',
  '}',
  '',
].join('\n')

function write(text) {
  fs.writeFileSync(cfgPath, text, 'utf-8')
}
function read() {
  return fs.readFileSync(cfgPath, 'utf-8')
}

beforeEach(() => {
  cfgPath = path.join(tmpRoot, 'opencode-' + Math.random().toString(36).slice(2) + '.jsonc')
})

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('listServers', () => {
  it('解析 legacy 扁平形状，注释不影响读取', () => {
    const r = mcp.listServers(LEGACY)
    expect(r.shape).toBe('legacy')
    expect(r.servers.map((s) => s.name)).toEqual(['websearch', 'firecrawl'])
    expect(r.servers[0]).toMatchObject({ type: 'remote', url: 'https://mcp.example.com/mcp', enabled: true, hasHeaders: true })
    expect(r.servers[1]).toMatchObject({ type: 'local', enabled: false, hasEnvironment: true })
    expect(r.servers[1].command).toEqual(['npx', '-y', 'firecrawl-mcp'])
  })

  it('不把 headers / environment 的值下发到渲染层', () => {
    const dumped = JSON.stringify(mcp.listServers(LEGACY).servers)
    expect(dumped).not.toContain('SECRET')
    expect(dumped).not.toContain('Authorization')
  })

  it('解析 native 形状并按 disabled 取反', () => {
    const r = mcp.listServers(NATIVE)
    expect(r.shape).toBe('native')
    expect(r.servers[0]).toMatchObject({ name: 'playwright', enabled: false })
  })

  it('丢弃只有 enabled 没有 type 的条目（内核同样会丢）', () => {
    const text = '{ "mcp": { "ghost": { "enabled": true } } }'
    expect(mcp.listServers(text).servers).toEqual([])
  })

  it('没有 mcp 键时返回空列表', () => {
    expect(mcp.listServers('{ "model": "x" }').servers).toEqual([])
  })
})

describe('tokenizeCommand', () => {
  it('按空白切分并保留引号内的空格', () => {
    expect(mcp.tokenizeCommand('npx -y @some/mcp-server')).toEqual(['npx', '-y', '@some/mcp-server'])
    expect(mcp.tokenizeCommand('node "C:\\Program Files\\srv.js" --port 1')).toEqual([
      'node',
      'C:\\Program Files\\srv.js',
      '--port',
      '1',
    ])
  })

  it('空串得到空数组', () => {
    expect(mcp.tokenizeCommand('   ')).toEqual([])
  })
})

describe('saveServer', () => {
  it('开关只改 enabled，保留注释与密钥字段', () => {
    write(LEGACY)
    const r = mcp.saveServer({ name: 'websearch', enabled: false }, cfgPath)
    expect(r).toEqual({ ok: true, changed: true })
    const text = read()
    expect(text).toContain('// 用户手写注释：不要动我')
    expect(text).toContain('Bearer SECRET')
    expect(text).toContain('FIRECRAWL_API_KEY')
    const listed = mcp.listServers(text).servers
    expect(listed.find((s) => s.name === 'websearch').enabled).toBe(false)
    expect(listed.find((s) => s.name === 'firecrawl').enabled).toBe(false)
  })

  it('新增本地服务器写成 command 数组', () => {
    write(LEGACY)
    const r = mcp.saveServer({ name: 'officecli', type: 'local', command: 'officecli mcp', enabled: true }, cfgPath)
    expect(r.ok).toBe(true)
    const added = mcp.listServers(read()).servers.find((s) => s.name === 'officecli')
    expect(added).toMatchObject({ type: 'local', enabled: true })
    expect(added.command).toEqual(['officecli', 'mcp'])
  })

  it('native 形状写 disabled，不写 enabled', () => {
    write(NATIVE)
    mcp.saveServer({ name: 'playwright', enabled: true }, cfgPath)
    const text = read()
    expect(text).toContain('"disabled": false')
    expect(text).not.toContain('"enabled"')
    expect(mcp.listServers(text).servers[0].enabled).toBe(true)
  })

  it('legacy 形状下拒绝保留键名', () => {
    write(LEGACY)
    const r = mcp.saveServer({ name: 'servers', type: 'remote', url: 'https://x/mcp' }, cfgPath)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('保留键')
  })

  it('缺少命令 / URL 时报错且不落盘', () => {
    write(LEGACY)
    const before = read()
    expect(mcp.saveServer({ name: 'bad', type: 'local', command: '  ' }, cfgPath).ok).toBe(false)
    expect(mcp.saveServer({ name: 'bad', type: 'remote' }, cfgPath).ok).toBe(false)
    expect(read()).toBe(before)
  })

  it('配置不是合法 JSONC 时放弃写入', () => {
    write('{ "mcp": {')
    const r = mcp.saveServer({ name: 'x', type: 'remote', url: 'https://x/mcp' }, cfgPath)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('JSONC')
  })

  it('内容无变化时不写盘', () => {
    write(LEGACY)
    const r = mcp.saveServer({ name: 'websearch', enabled: true }, cfgPath)
    expect(r).toEqual({ ok: true, changed: false })
  })
})

describe('removeServer', () => {
  it('删除条目并保留其余内容与注释', () => {
    write(LEGACY)
    const r = mcp.removeServer('firecrawl', cfgPath)
    expect(r).toEqual({ ok: true, changed: true })
    const text = read()
    expect(text).toContain('// 用户手写注释：不要动我')
    expect(mcp.listServers(text).servers.map((s) => s.name)).toEqual(['websearch'])
  })

  it('删不存在的服务器返回错误', () => {
    write(LEGACY)
    expect(mcp.removeServer('nope', cfgPath).ok).toBe(false)
  })
})

describe('buildEntry', () => {
  it('换类型时清掉另一种类型的专属字段', () => {
    const r = mcp.buildEntry(
      { type: 'local', command: ['x'], environment: { A: '1' } },
      { type: 'remote', url: 'https://x/mcp' },
      'legacy',
    )
    expect(r.entry).toEqual({ type: 'remote', url: 'https://x/mcp' })
  })

  it('单纯开关不动其他字段', () => {
    const r = mcp.buildEntry(
      { type: 'local', command: ['x'], environment: { A: '1' } },
      { enabled: false },
      'legacy',
    )
    expect(r.entry).toEqual({ type: 'local', command: ['x'], environment: { A: '1' }, enabled: false })
  })
})

describe('readSnapshot', () => {
  it('报告路径、形状与解析错误数', () => {
    write(LEGACY)
    const s = mcp.readSnapshot(cfgPath)
    expect(s.path).toBe(cfgPath)
    expect(s.exists).toBe(true)
    expect(s.shape).toBe('legacy')
    expect(s.parseErrors).toBe(0)
    expect(s.servers).toHaveLength(2)
  })

  it('文件不存在时不抛错且 parseErrors 为 0，首次保存可正常建文件', () => {
    const missing = path.join(tmpRoot, 'missing.jsonc')
    const s = mcp.readSnapshot(missing)
    expect(s.exists).toBe(false)
    expect(s.parseErrors).toBe(0)
    expect(s.servers).toEqual([])

    const saved = mcp.saveServer({ name: 'first', type: 'remote', url: 'https://example.com/mcp' }, missing)
    expect(saved.ok).toBe(true)
    expect(saved.changed).toBe(true)
    const after = mcp.readSnapshot(missing)
    expect(after.exists).toBe(true)
    expect(after.servers.map((x) => x.name)).toEqual(['first'])
  })

  it('混合形态（mcp.servers + 扁平项）下可开关与删除扁平项，同名并存一并清理', () => {
    write(JSON.stringify({
      mcp: {
        servers: { a: { type: 'remote', url: 'https://a.test/mcp' }, dup: { type: 'remote', url: 'https://d1.test/mcp' } },
        legacyFlat: { type: 'remote', url: 'https://flat.test/mcp', enabled: true },
        dup: { type: 'remote', url: 'https://d2.test/mcp', enabled: true },
      },
    }, null, 2))
    const toggled = mcp.saveServer({ name: 'legacyFlat', enabled: false }, cfgPath)
    expect(toggled.ok).toBe(true)
    const afterToggle = mcp.readSnapshot(cfgPath)
    expect(afterToggle.servers.find((x) => x.name === 'legacyFlat')?.enabled).toBe(false)

    const rm = mcp.removeServer('legacyFlat', cfgPath)
    expect(rm.ok).toBe(true)
    const rmDup = mcp.removeServer('dup', cfgPath)
    expect(rmDup.ok).toBe(true)
    const after = mcp.readSnapshot(cfgPath)
    expect(after.servers.map((x) => x.name)).toEqual(['a'])
  })
})
