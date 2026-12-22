// files.cjs 技能目录名校验单测：非法名称不能越出 skills 目录
const fs = require('fs')
const os = require('os')
const path = require('path')

// 用临时目录当数据目录，绝不碰真实 ~/.xiake
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'xiake-files-'))
const prevHome = process.env.HOME
const prevUserProfile = process.env.USERPROFILE
process.env.HOME = tmpHome
process.env.USERPROFILE = tmpHome

const db = require('./database.cjs')
db.resetDataDirCache()

const files = require('./files.cjs')

const skillsDir = path.join(tmpHome, '.xiake', 'skills')

afterAll(() => {
  process.env.HOME = prevHome
  if (prevUserProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = prevUserProfile
  db.resetDataDirCache()
  fs.rmSync(tmpHome, { recursive: true, force: true })
})

describe('技能目录名校验（防路径穿越）', () => {
  it('正常名称可以写 / 读 / 删', () => {
    files.writeSkill('my-skill', '---\nname: my-skill\n---\nbody')
    expect(files.readSkill('my-skill')).toContain('body')
    const dir = path.join(skillsDir, 'my-skill')
    expect(fs.existsSync(path.join(dir, 'SKILL.md'))).toBe(true)
    files.deleteSkill('my-skill')
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('带路径分隔符 / 穿越的名称被拒绝写入，且不会在 skills 目录外落盘', () => {
    const outside = path.join(tmpHome, 'evil-target')
    for (const bad of ['../evil-target', '..\\evil-target', 'a/b', 'a\\b', '..', '.', '', '  ']) {
      expect(() => files.writeSkill(bad, 'x')).toThrow()
      expect(files.readSkill(bad)).toBeNull()
      expect(() => files.deleteSkill(bad)).toThrow()
    }
    expect(fs.existsSync(outside)).toBe(false)
  })

  it('deleteSkill 不会递归删掉 skills 目录外的目录', () => {
    const victim = path.join(tmpHome, 'victim')
    fs.mkdirSync(victim, { recursive: true })
    fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep')
    expect(() => files.deleteSkill('../victim')).toThrow()
    expect(fs.existsSync(path.join(victim, 'keep.txt'))).toBe(true)
  })

  it('兼容 Windows CRLF frontmatter 与目录名/frontmatter name 不一致的删除', () => {
    const dir = path.join(skillsDir, 'xiake-workflow')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      '---\r\nname: Xiake Workflow\r\ndescription: "test desc"\r\ntriggers:\r\n  - plan\r\n---\r\nbody',
      'utf-8',
    )
    const list = files.readSkills()
    const found = list.find((s) => s.dirName === 'xiake-workflow')
    expect(found).toBeTruthy()
    expect(found.name).toBe('Xiake Workflow')
    expect(found.description).toBe('test desc')
    expect(found.triggers).toEqual(['plan'])
    // 按 frontmatter name 也能正确删除 xiake-workflow 目录
    files.deleteSkill('Xiake Workflow')
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('带引号与冒号的 frontmatter name 可正常解析与删除', () => {
    const dir = path.join(skillsDir, 'quoted-skill')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      '---\nname: "Plan: Review"\ndescription: "desc"\n---\nbody',
      'utf-8',
    )
    const found = files.readSkills().find((s) => s.dirName === 'quoted-skill')
    expect(found.name).toBe('Plan: Review')
    files.deleteSkill('Plan: Review')
    expect(fs.existsSync(dir)).toBe(false)
  })
})
