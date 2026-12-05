// 会话文件夹持久化
// 与置顶会话同一套写法：走 settings IPC 落盘，读到损坏数据时降级成空列表而不是抛错

import { getAPI, isElectron } from '@/lib/ipc'
import { safeJsonParse } from '@/lib/safeJson'

const SESSION_FOLDERS_KEY = 'session-folders'

/** 一个文件夹：名称 + 归属的会话 id（一个会话最多属于一个文件夹） */
export interface SessionFolder {
  id: string
  name: string
  sessionIds: string[]
}

/** 落盘结构 */
export interface SessionFoldersData {
  folders: SessionFolder[]
}

// 解析持久化数据：单个文件夹结构对不上就丢它，绝不抛错
function parseFolders(raw: string | null): SessionFolder[] {
  const data = safeJsonParse<Partial<SessionFoldersData>>(raw, {})
  if (!data || !Array.isArray(data.folders)) return []

  const seen = new Set<string>()
  const folders: SessionFolder[] = []
  for (const item of data.folders) {
    if (!item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string') continue
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const sessionIds = Array.isArray(item.sessionIds)
      ? item.sessionIds.filter((id): id is string => typeof id === 'string' && !!id)
      : []
    folders.push({ id: item.id, name: item.name, sessionIds })
  }
  return folders
}

/** 读取全部文件夹 */
export async function getSessionFolders(): Promise<SessionFolder[]> {
  if (!isElectron()) return []
  const raw = await getAPI().settings.get(SESSION_FOLDERS_KEY)
  return parseFolders(raw)
}

/** 写回全部文件夹 */
export async function setSessionFolders(folders: SessionFolder[]): Promise<void> {
  if (!isElectron()) return
  const data: SessionFoldersData = { folders }
  await getAPI().settings.set(SESSION_FOLDERS_KEY, JSON.stringify(data))
}

/** 把会话从所有文件夹里摘掉（会话被删除时用），没变化时返回原数组 */
export function removeSessionFromFolders(folders: SessionFolder[], sessionID: string): SessionFolder[] {
  if (!folders.some((f) => f.sessionIds.includes(sessionID))) return folders
  return folders.map((f) =>
    f.sessionIds.includes(sessionID) ? { ...f, sessionIds: f.sessionIds.filter((id) => id !== sessionID) } : f,
  )
}

/** 生成文件夹 id（不依赖 crypto.randomUUID —— 自定义协议下可能不在安全上下文） */
export function createFolderId(): string {
  return `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
