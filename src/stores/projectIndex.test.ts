// 项目索引单测
//
// 索引只是把「每个会话 × 每个项目」的两重循环换成查表，
// 匹配规则必须与原先完全一致：projectID 精确命中优先，
// 否则按目录路径取最深的根（D:/Projects/xxx 要赢过 D:/Projects）。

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

  it('projectID 没有对应项目时退回路径匹配', () => {
    const s = { projectID: 'p-unknown', directory: 'D:/Projects/alpha/src' }
    expect(findProjectByLookup(s, lookup)?.id).toBe('p2')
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
})
