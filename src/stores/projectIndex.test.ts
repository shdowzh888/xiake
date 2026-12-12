// 项目索引单测
//
// 索引只是把「每个会话 × 每个项目」的两重循环换成查表，**匹配规则不许变**：
//   1. projectID 精确命中优先；
//   2. projectID 命中不了（那个项目已被从侧栏移除）→ 返回 undefined，**不按路径猜**；
//   3. 没有 projectID 的旧会话才按目录路径取最深的根（D:/Projects/xxx 要赢过 D:/Projects）。

import { describe, it, expect } from 'vitest'
import { buildProjectLookup, findProjectByLookup, normalizeDir } from './projectIndex'

const P = (id: string, directory: string, name = id) => ({ id, directory, name })

describe('normalizeDir', () => {
  it('统一分隔符并去掉尾斜杠', () => {
    expect(normalizeDir('D:\\Projects\\app\\')).toBe('d:/projects/app')
    expect(normalizeDir('/home/user/')).toBe('/home/user')
  })

  it('Windows 盘符路径大小写不敏感', () => {
    expect(normalizeDir('D:/Projects/App')).toBe(normalizeDir('d:/projects/app'))
  })
})

describe('findProjectByLookup', () => {
  const projects = [P('p1', 'D:/Projects'), P('p2', 'D:/Projects/alpha'), P('p3', '/home/me/work')]
  const lookup = buildProjectLookup(projects)

  it('projectID 精确命中优先于路径匹配', () => {
    const s = { projectID: 'p3', directory: 'D:/Projects/alpha/src' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p3')
  })

  it('没有 projectID 时按路径取最深的根', () => {
    const s = { projectID: '', directory: 'D:/Projects/alpha/src' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p2')
  })

  it('父目录不会抢走子项目的会话', () => {
    const s = { projectID: '', directory: 'D:/Projects/alpha' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p2')
  })

  it('不在任何项目下时返回 undefined', () => {
    const s = { projectID: '', directory: 'E:/elsewhere' }
    expect(findProjectByLookup(s, lookup)).toBeUndefined()
  })

  it('空目录返回 undefined', () => {
    expect(findProjectByLookup({ projectID: '', directory: '' }, lookup)).toBeUndefined()
    expect(findProjectByLookup({ projectID: '', directory: '' }, lookup)).toBeUndefined()
  })

  it('projectID 命中但目录不同，也以 projectID 为准', () => {
    const s = { projectID: 'p1', directory: 'D:/Projects/alpha/src' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p1')
  })

  it('projectID 命中不了时返回 undefined，不按路径兜底', () => {
    // 规则：内核给了 projectID 就只认 projectID。命中不了说明那个项目已被
    // 从侧栏移除 —— 这时若按路径兜底，父目录项目会把它吸收，会话凭空消失。
    const s = { projectID: 'p-unknown', directory: 'D:/Projects/alpha/src' }
    expect(findProjectByLookup(s, lookup)).toBeUndefined()
  })

  it('被移除的子项目会话不会被父目录项目吸收', () => {
    // 场景：子项目 alpha 已从侧栏移除（不再可见），父项目 D:/Projects 仍可见。
    // 会话带着 alpha 的 projectID —— 必须落回「未归入项目」，不能被父项目吃掉。
    const visible = [P('p1', 'D:/Projects')]
    const s = { projectID: 'p2', directory: 'D:/Projects/alpha/src' }
    expect(findProjectByLookup(s, buildProjectLookup(visible))).toBeUndefined()
  })

  it('前缀相同但不是子目录时，归到父项目（与原实现语义一致）', () => {
    // 原实现用的是 dir.startsWith(root + '/')，所以 D:/Projects/alphaX
    // 会被 D:/Projects 收下（只差一级分隔符的目录也算在父项目里）。
    // 这里必须保持同样口径 —— 索引只是加速手段，不能顺手改归属规则。
    const s = { projectID: '', directory: 'D:/Projects/alphaX' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p1')
  })

  it('大小写不同的 Windows 路径仍能命中', () => {
    const s = { projectID: '', directory: 'd:/projects/ALPHA/src' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p2')
  })
})

describe('buildProjectLookup', () => {
  it('空 id 的项目不进入 byID（无法用 projectID 命中）', () => {
    const lookup = buildProjectLookup([P('', 'D:/Projects')])
    expect(lookup.byID.size).toBe(0)
  })

  it('根目录按长度降序排列（先命中者即最深）', () => {
    const lookup = buildProjectLookup([P('p1', 'D:/Projects'), P('p2', 'D:/Projects/alpha')])
    expect(lookup.roots[0].root.length).toBeGreaterThan(lookup.roots[1].root.length)
  })

  it('同 id 出现多次时取先出现的那个（与旧实现首个命中一致）', () => {
    const lookup = buildProjectLookup([P('p1', 'D:/Projects/a'), P('p1', 'D:/Projects/b')])
    expect(lookup.byID.get('p1')?.directory).toBe('D:/Projects/a')
  })
})
