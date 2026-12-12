// 项目索引：把「每个会话找所属项目」从 O(会话数 × 项目数) 次字符串运算降到查表
//
// 背景：会话列表可达上万条（内核分页上限），项目几十个。原先两处都按
// 「每个会话 × 每个项目」两重循环匹配，且循环里反复做路径归一化
// （正则 + 替换 + 小写化），几十万次字符串分配 —— 侧栏每次刷新会话列表都要重来一遍。
//
// 这里把归一化结果预先算好、建索引，之后每次匹配只做常数级查表。

export interface ProjectEntry {
  id: string
  directory: string
  name: string
  vcs?: string
  exists?: boolean
}

/** 路径归一化：统一分隔符、去尾斜杠、Windows 盘符与大小写不敏感 */
export function normalizeDir(dir: string): string {
  const unified = (dir || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-zA-Z]:/.test(unified) ? unified.toLowerCase() : unified
}

export interface ProjectLookup {
  /** projectID → 项目条目 */
  byID: Map<string, ProjectEntry>
  /** 归一化根目录 → 项目条目，按根目录长度降序（先命中者即最深的匹配） */
  roots: Array<{ root: string; project: ProjectEntry }>
}

/**
 * 建索引。
 * byID 只收非空 id（空 id 的项目无法用 projectID 精确命中）。
 * 同 id 出现多次时取先出现的那个 —— 旧实现是 projects.find(p => p.id === ...)，
 * 「首个命中」口径；委托到查表后不能变成「后者覆盖前者」。
 */
export function buildProjectLookup(projects: ProjectEntry[]): ProjectLookup {
  const byID = new Map<string, ProjectEntry>()
  const roots: Array<{ root: string; project: ProjectEntry }> = []
  for (const p of projects) {
    if (p.id && !byID.has(p.id)) byID.set(p.id, p)
    const root = normalizeDir(p.directory)
    if (!root) continue
    roots.push({ root, project: p })
  }
  // 长的根目录优先：D:/Projects/xxx 要比 D:/Projects 更深，命中即最深的那个
  roots.sort((a, b) => b.root.length - a.root.length)
  return { byID, roots }
}

/**
 * 查会话所属项目。规则（与原 `findProjectForSession` 一致，别改）：
 *   1. projectID 精确命中优先；
 *   2. 内核已经给出 projectID、但该 id 不在可见项目里 → **不猜**，返回 undefined，
 *      交给侧栏「对话」区的「N 条来自已移除的项目」提示；
 *      （若这时按路径兜底，被移除的子项目会被父目录项目吸收 —— 会话凭空消失）
 *   3. 没有 projectID 的旧会话才按目录路径兜底，取最深的根。
 */
export function findProjectByLookup(
  session: { projectID?: string; directory?: string },
  lookup: ProjectLookup,
): ProjectEntry | undefined {
  if (session.projectID) {
    // 有 projectID 就只认 projectID：命中不了也不按路径猜
    return lookup.byID.get(session.projectID)
  }
  const dir = normalizeDir(session.directory ?? '')
  if (!dir) return undefined
  for (const { root, project } of lookup.roots) {
    if (dir === root || dir.startsWith(root + '/')) return project
  }
  return undefined
}
