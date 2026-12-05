// 数据目录迁移单测：只操作临时目录，绝不碰用户真实的 ~/.mimocode / ~/.xiake
const fs = require('fs')
const os = require('os')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')
const db = require('./database.cjs')

const realHomedir = os.homedir
const realRenameSync = fs.renameSync
const realCpSync = fs.cpSync

let home = ''

// 造一个「老用户」库：带一张迁移不会碰的探针表，用来证明数据没丢
function seedLegacyDb(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const d = new DatabaseSync(path.join(dir, 'mimo-code.db'))
  d.exec('CREATE TABLE probe (v TEXT)')
  d.prepare('INSERT INTO probe (v) VALUES (?)').run('keep-me')
  d.close()
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'xiake-datadir-'))
  os.homedir = () => home
  db.resetDataDirCache()
})

afterEach(() => {
  os.homedir = realHomedir
  fs.renameSync = realRenameSync
  fs.cpSync = realCpSync
  try { db.closeDatabase() } catch {}
  db.resetDataDirCache()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('migrateLegacyDataDir', () => {
  it('没有旧目录时直接用新目录，且不创建任何东西', () => {
    const r = db.migrateLegacyDataDir(home)
    expect(r.dir).toBe(path.join(home, '.xiake'))
    expect(r.moved).toBe(false)
    expect(r.reason).toBe('no-legacy')
    expect(fs.existsSync(path.join(home, '.xiake'))).toBe(false)
  })

  it('旧目录存在且新目录不存在：整目录搬走，内容完整', () => {
    const legacy = path.join(home, '.mimocode')
    fs.mkdirSync(path.join(legacy, 'skills', 'demo'), { recursive: true })
    fs.writeFileSync(path.join(legacy, 'skills', 'demo', 'SKILL.md'), 'x')
    const r = db.migrateLegacyDataDir(home)
    expect(r.moved).toBe(true)
    expect(r.reason).toBe('renamed')
    expect(fs.existsSync(legacy)).toBe(false)
    expect(fs.readFileSync(path.join(home, '.xiake', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('x')
  })

  it('DB 文件连同 -wal / -shm 侧车一起改名', () => {
    const legacy = path.join(home, '.mimocode')
    fs.mkdirSync(legacy, { recursive: true })
    for (const suffix of ['', '-wal', '-shm']) {
      fs.writeFileSync(path.join(legacy, 'mimo-code.db' + suffix), 'x')
    }
    db.migrateLegacyDataDir(home)
    const target = path.join(home, '.xiake')
    expect(fs.existsSync(path.join(target, 'mimo-code.db'))).toBe(false)
    expect(fs.existsSync(path.join(target, 'xiake.db'))).toBe(true)
    expect(fs.existsSync(path.join(target, 'xiake.db-wal'))).toBe(true)
    expect(fs.existsSync(path.join(target, 'xiake.db-shm'))).toBe(true)
  })

  it('新目录已存在时不动旧目录', () => {
    const legacy = path.join(home, '.mimocode')
    fs.mkdirSync(legacy, { recursive: true })
    fs.writeFileSync(path.join(legacy, 'marker'), 'old')
    fs.mkdirSync(path.join(home, '.xiake'), { recursive: true })
    const r = db.migrateLegacyDataDir(home)
    expect(r.moved).toBe(false)
    expect(r.reason).toBe('target-exists')
    expect(fs.existsSync(path.join(legacy, 'marker'))).toBe(true)
  })

  it('改名与复制都失败时回退旧目录，旧数据原样保留', () => {
    const legacy = path.join(home, '.mimocode')
    fs.mkdirSync(legacy, { recursive: true })
    fs.writeFileSync(path.join(legacy, 'marker'), 'old')
    fs.renameSync = () => { throw new Error('EPERM') }
    fs.cpSync = () => { throw new Error('EPERM') }
    const r = db.migrateLegacyDataDir(home)
    expect(r.reason).toBe('migrate-failed')
    expect(r.dir).toBe(legacy)
    expect(fs.existsSync(path.join(legacy, 'marker'))).toBe(true)
  })

  it('重复调用幂等：第二次不再搬动', () => {
    fs.mkdirSync(path.join(home, '.mimocode'), { recursive: true })
    expect(db.migrateLegacyDataDir(home).moved).toBe(true)
    expect(db.migrateLegacyDataDir(home).moved).toBe(false)
  })
})

describe('initDatabase 走迁移后的目录', () => {
  it('全新安装：建在 ~/.xiake/xiake.db', () => {
    db.initDatabase()
    expect(fs.existsSync(path.join(home, '.xiake', 'xiake.db'))).toBe(true)
  })

  it('老用户升级：数据随目录搬过来，旧库内容可读', () => {
    seedLegacyDb(path.join(home, '.mimocode'))
    const d = db.initDatabase()
    expect(d.prepare('SELECT v FROM probe').get().v).toBe('keep-me')
    expect(fs.existsSync(path.join(home, '.mimocode'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.xiake', 'xiake.db'))).toBe(true)
  })

  it('目录迁移失败时继续用旧目录 + 旧 DB 文件名，不开新库', () => {
    seedLegacyDb(path.join(home, '.mimocode'))
    fs.renameSync = () => { throw new Error('EPERM') }
    fs.cpSync = () => { throw new Error('EPERM') }
    const d = db.initDatabase()
    expect(d.prepare('SELECT v FROM probe').get().v).toBe('keep-me')
    expect(fs.existsSync(path.join(home, '.xiake'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.mimocode', 'mimo-code.db'))).toBe(true)
  })
})
