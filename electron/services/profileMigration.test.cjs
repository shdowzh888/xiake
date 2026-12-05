// profileMigration 单测：只操作临时目录，绝不碰用户真实的 %APPDATA%
const fs = require('fs')
const os = require('os')
const path = require('path')
const { adoptLegacySafeStorageState } = require('./profileMigration.cjs')

let root = ''
let appData = ''
let userData = ''

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'xiake-profile-'))
  appData = path.join(root, 'appData')
  userData = path.join(appData, 'xiake')
  fs.mkdirSync(appData, { recursive: true })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function seedLegacy(name, content) {
  const dir = path.join(appData, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'Local State'), content)
  return dir
}

describe('adoptLegacySafeStorageState', () => {
  it('没有旧 profile 时不动任何东西', () => {
    const r = adoptLegacySafeStorageState({ userData, appData, legacyProfileNames: ['mimo-studio'] })
    expect(r.adopted).toBe(false)
    expect(r.reason).toBe('no-legacy')
    expect(fs.existsSync(path.join(userData, 'Local State'))).toBe(false)
  })

  it('旧 profile 有 Local State 时复制到新 profile，内容一致', () => {
    seedLegacy('mimo-studio', '{"os_crypt":{"encrypted_key":"abc"}}')
    const r = adoptLegacySafeStorageState({ userData, appData, legacyProfileNames: ['mimo-studio'] })
    expect(r.adopted).toBe(true)
    expect(r.reason).toBe('copied')
    expect(fs.readFileSync(path.join(userData, 'Local State'), 'utf8')).toBe('{"os_crypt":{"encrypted_key":"abc"}}')
  })

  it('新 profile 已有 Local State 时不覆盖（改名后重新填的 Key 不能被弄丢）', () => {
    seedLegacy('mimo-studio', 'old')
    fs.mkdirSync(userData, { recursive: true })
    fs.writeFileSync(path.join(userData, 'Local State'), 'new')
    const r = adoptLegacySafeStorageState({ userData, appData, legacyProfileNames: ['mimo-studio'] })
    expect(r.adopted).toBe(false)
    expect(r.reason).toBe('target-exists')
    expect(fs.readFileSync(path.join(userData, 'Local State'), 'utf8')).toBe('new')
  })

  it('按顺序取第一个存在的旧 profile', () => {
    seedLegacy('mimo-code', 'from-code')
    seedLegacy('mimo-studio', 'from-studio')
    const r = adoptLegacySafeStorageState({ userData, appData, legacyProfileNames: ['mimo-code', 'mimo-studio'] })
    expect(r.adopted).toBe(true)
    expect(fs.readFileSync(path.join(userData, 'Local State'), 'utf8')).toBe('from-code')
  })

  it('参数缺失时安全返回', () => {
    expect(adoptLegacySafeStorageState({}).reason).toBe('bad-args')
  })
})
