// OpenCode v2 内核适配器（@opencode/sdk 进程内宿主，IPC 桥接）
//
// 主进程持有 SDK 宿主（opencodeHost.cjs），本适配器把 EngineClient 接口
// 翻译成 engine:* IPC 调用；内核事件经主进程翻译成应用归一化词表后
// 通过 'engine:event' 频道回流，本类按旧 HTTP/SSE 客户端相同的分发模式派发。
//
// 已知限制：
// - 终端 PTY：v2 SDK 侧未接入，调用抛不支持（主进程本地 shell 终端 IPC 也已随单内核收敛删除）
// - 附件：prompt 的 files 参数已接通（data: / file: URL）；回读时把消息的 files[] 映射成 file part

import type { EngineClient, EngineConnectOptions, EngineSendMessageOptions } from './types'
import { normalizeInboxList } from './inbox'
import { normalizeRevert } from './revert'
import { normalizeFormList, normalizeFormDetail, classifyFormError } from './form'
import type {
  SessionInfo,
  InboxItem,
  RevertState,
  FormInfo,
  FormDetail,
  FormAnswer,
  FormActionResult,
  MessageWithParts,
  PartInput,
  SkillInfo,
  FileDiff,
  AgentInfo,
  ProviderInfo,
  KernelModelInfo,
  KernelCommandInfo,
  KernelAgentInfo,
  KernelProject,
  HealthResponse,
  PermissionReply,
  KernelPermissionRule,
  SavedPermission,
  GlobalSSEEvent,
  SSEEventPayload,
} from '../xiakeTypes'
import { getAPI, isElectron } from '../ipc'
import { mapV2Message, sortAscending, findTurnIdle } from './v2message'

type EventHandler = (payload: SSEEventPayload, event: GlobalSSEEvent) => void

// 轮询参数：首拍立即（发出消息后不再先睡 1.5s），之后按 300ms → 600ms → 1s → 1.5s 退避；
// 这一拍有变化就回到最快档，收到收尾信号立刻拍下一拍（不必等间隔）。
// 2 小时是兜底上限（内核既不落 idle 行、收尾事件也没来时，别让轮询永不停）；
// 收到收尾事件后最多再补 4.5 秒，等内核把 idle 行和最后一段内容落盘
const POLL_INTERVAL_STEPS_MS = [300, 600, 1000, 1500]
const POLL_MAX_DURATION_MS = 2 * 60 * 60 * 1000
const POLL_GRACE_MS = 4500
// 每拍只取最新 N 条：内核 message.list 按 seq 排序 + SQL LIMIT，长会话不必每拍回放整段历史
const POLL_TAIL_MESSAGES = 30

// 内容指纹：只用来判断「这一拍和上一拍是否一样」。存长度 + 简易哈希，
// 不把整段 JSON 留在内存里（长会话会越攒越多）
//
// 原先这里对每个 part 先 JSON.stringify 再哈希：工具输出几百 KB 时，
// 每拍都要把整段内容序列化一遍（几十 MB/s 的垃圾），流式越长越卡。
// 现在改成「按类型挑关键字段」直接哈希：
//   - 文本 / 推理：只哈希 text（流式增量最大的字段）
//   - 工具：哈希 status + output + input（output 变化才是卡片要更新的原因）
//   - 其他：退回 JSON 路径（结构未知，宁可慢也别判错）
// 哈希输入与长度都参与，等长不同内容照样能分辨（不会漏判变化）。
export function hashString(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return h
}

// 递归值哈希：直接遍历对象 / 数组计算确定性 32 位哈希，避免每拍轮询对工具 input / metadata / time
// 做多次 JSON.stringify 制造临时大字符串垃圾。depth 上限兜底防环引用。
function hashValue(h: number, value: unknown, depth = 0): number {
  if (value === null) return hashString(h, '\x01n')
  if (value === undefined) return hashString(h, '\x01u')
  const t = typeof value
  if (t === 'string') return hashString(hashString(h, '\x01s' + (value as string).length + ':'), value as string)
  if (t === 'number') return hashString(h, '\x01d' + String(value))
  if (t === 'boolean') return hashString(h, value ? '\x01T' : '\x01F')
  if (depth > 8) return hashString(h, '\x01…')
  if (Array.isArray(value)) {
    let acc = hashString(h, '\x01[' + value.length)
    for (let i = 0; i < value.length; i++) acc = hashValue(acc, value[i], depth + 1)
    return hashString(acc, '\x01]')
  }
  if (t === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
    let acc = hashString(h, '\x01{' + keys.length)
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      acc = hashString(acc, '\x02' + k + '=')
      acc = hashValue(acc, (value as Record<string, unknown>)[k], depth + 1)
    }
    return hashString(acc, '\x01}')
  }
  return hashString(h, '\x01?' + String(value))
}

/** 内容指纹（导出供单测）：内容变了必须算出不同的值 */
export function fingerprint(value: unknown): string {
  if (value && typeof value === 'object' && 'type' in value) {
    const p = value as any
    if (p.type === 'text' || p.type === 'reasoning') {
      const text = typeof p.text === 'string' ? p.text : ''
      return `t:${text.length}:${hashString(5381, text)}`
    }
    if (p.type === 'tool') {
      const st = p.state ?? {}
      // 字段间补分隔符并纳入 metadata / time，避免工具耗时或 metadata 更新被指纹拦截；
      // input / metadata / time 改走无分配递归哈希，不再每拍三次 JSON.stringify
      let h = hashString(5381, String(st.status ?? ''))
      h = hashString(h, '\0' + String(st.output ?? ''))
      h = hashString(h, '\0' + String(st.error ?? ''))
      h = hashString(h, '\0' + String(st.title ?? ''))
      h = hashValue(hashString(h, '\0i'), st.input ?? null)
      h = hashValue(hashString(h, '\0m'), st.metadata ?? null)
      h = hashValue(hashString(h, '\0t'), st.time ?? null)
      return `o:${h}`
    }
  }
  const s = JSON.stringify(value) ?? ''
  return `j:${s.length}:${hashString(5381, s)}`
}

function mapSession(s: any): SessionInfo {
  if (!s || typeof s !== 'object') return s
  return {
    id: s.id,
    slug: s.slug ?? s.id,
    projectID: s.projectID ?? '',
    workspaceID: s.workspaceID ?? s.location?.workspaceID,
    // v2 的 SessionInfo 把目录放在 location.directory（没有顶层 directory）；
    // 目录决定项目归属，读错会让所有会话都落不进项目
    directory: s.location?.directory ?? s.directory ?? '',
    parentID: s.parentID,
    title: s.title ?? s.name ?? '',
    version: s.version ?? '',
    time: s.time ?? { created: Date.now(), updated: Date.now() },
    share: s.share,
    summary: s.summary,
    permissions: Array.isArray(s.permissions) ? s.permissions : undefined,
    revert: s.revert,
  }
}

export class OpencodeV2Engine implements EngineClient {
  private connected = false
  private handlers = new Map<string, Set<EventHandler>>()
  private wildcardHandlers = new Set<EventHandler>()
  private connectionChangeHandlers = new Set<(connected: boolean) => void>()
  private eventBridgeInstalled = false

  private api() {
    if (!isElectron()) throw new Error('opencode-v2 引擎仅在 Electron 环境可用')
    return getAPI().engine
  }

  // === 事件分发（与旧 HTTP/SSE 客户端相同的模式）===

  private dispatch(payload: SSEEventPayload) {
    if (!payload?.type) return
    // 收尾信号记一笔：轮询据此判断本轮是否已结束（见 pollMessages）。
    // session.turn.done 是主进程从内核的 execution.succeeded / interrupted 翻译来的内部信号，
    // 没有 handler 订阅它 —— 界面置空闲要等轮询把最后一段内容补齐，由 emitIdle 统一发
    // SSEEventPayload 的字面量联合没收录 session.idle，先放宽成 string 再比较
    const sid = (payload.properties as any)?.sessionID
    const type = payload.type as string
    if (sid && (type === 'session.turn.done' || type === 'session.idle' || type === 'session.error')) {
      this.turnDone.add(sid)
      // 叫醒正在等间隔的轮询：收尾信号到了就该立刻补拍，不必等下一拍
      this.wakeups.get(sid)?.()
    }
    // 外部开启的新一轮（排队消息送达 / 定时任务 / 另一个客户端）：上一轮结束时轮询已停，
    // 这里重新起拍，否则这一轮的内容没人回放，界面一直停在上一轮结尾。
    // 若本会话正处于 sendMessage / runCommand / compactSession 在途提交中，已提前写好 turnSentAt，
    // 不能用更晚的 Date.now() 覆写它或抹掉收尾信号，否则极速轮次的 idleRow 会被漏判
    const status = (payload.properties as any)?.status
    if (sid && status?.type === 'busy') {
      // 外部开启的新一轮（排队消息送达 / 定时任务 / 另一个客户端）：
      // 1) 上一轮已停（!polling），或
      // 2) 上一轮已收到收尾信号正处于 4.5s 宽限期 / 尾拍（turnDone 或 pollInGrace）
      // 两种情况都必须推进 turnSentAt 并强制重启新一代轮询，否则旧轮次的 idleRow / graceDeadline
      // 会把刚送达的新一轮提前置 idle 并停掉轮询，导致排队回复全程失踪。
      const endingPrevTurn = this.turnDone.has(sid) || this.pollInGrace.has(sid)
      if (!this.inFlightTurns.has(sid) && (!this.polling.has(sid) || endingPrevTurn)) {
        this.turnDone.delete(sid)
        this.pollInGrace.delete(sid)
        this.turnSentAt.set(sid, Math.max(Date.now(), (this.turnSentAt.get(sid) ?? 0) + 1))
        this.startPoll(sid, true)
      }
    }
    const typeHandlers = this.handlers.get(payload.type)
    if (typeHandlers) {
      for (const h of typeHandlers) {
        try { h(payload, { payload } as GlobalSSEEvent) } catch (e) { console.error('[OpencodeV2] handler error:', e) }
      }
    }
    for (const h of this.wildcardHandlers) {
      try { h(payload, { payload } as GlobalSSEEvent) } catch (e) { console.error('[OpencodeV2] wildcard error:', e) }
    }
  }

  private installEventBridge() {
    if (this.eventBridgeInstalled || !isElectron()) return
    this.eventBridgeInstalled = true
    getAPI().engine.onEvent((payload) => {
      try { this.dispatch(payload as SSEEventPayload) } catch (e) { console.error('[OpencodeV2] event dispatch error:', e) }
    })
  }

  // === 生命周期 ===

  connect(opts: EngineConnectOptions, onConnectionChange?: (connected: boolean) => void): () => void {
    this.installEventBridge()
    let unsub: (() => void) | undefined
    if (onConnectionChange) {
      this.connectionChangeHandlers.add(onConnectionChange)
      unsub = () => this.connectionChangeHandlers.delete(onConnectionChange)
    }
    this.api().ensureHost()
      .then((r) => {
        if (!r.ok) {
          console.error('[OpencodeV2] host 启动失败:', r.error)
          this.connected = false
          this.notify(false)
          return
        }
        this.connected = true
        this.notify(true)
      })
      .catch((e) => {
        console.error('[OpencodeV2] connect error:', e)
        this.connected = false
        this.notify(false)
      })
    return unsub || (() => {})
  }

  disconnect() {
    // 宿主是应用级单例，disconnect 只断开"连接"语义，不杀宿主；但需中止所有在途轮询并释放内存
    this.connected = false
    for (const sid of Array.from(this.polling)) this.stopPoll(sid)
    this.snapshots.clear()
    this.turnSentAt.clear()
    this.turnDone.clear()
    this.pollInGrace.clear()
    this.inFlightTurns.clear()
    this.handlers.clear()
    this.wildcardHandlers.clear()
  }

  private notify(connected: boolean) {
    for (const h of this.connectionChangeHandlers) {
      try { h(connected) } catch (e) { console.error('[OpencodeV2] connect handler error:', e) }
    }
  }

  get isConnected() {
    return this.connected
  }

  // 宿主是异步启动的：界面能比内核先操作（冷启动时点「新建对话」）。
  // 依赖内核的动作先确认宿主活着，顺带把连接状态置上 ——
  // 否则 isConnected 仍是 false，chatFlow 会把消息判成「内核离线」走 directChat，
  // 消息只留在渲染层、不进内核库（重开这个会话就没了）。
  // 主进程那侧 engine:session:create 会等宿主就绪，这里只是把状态对齐。
  private async ensureReady(): Promise<void> {
    if (this.connected) return
    try {
      const r = await this.api().ensureHost()
      if (r?.ok) {
        this.connected = true
        this.notify(true)
      }
    } catch (e) {
      console.error('[OpencodeV2] ensureReady failed:', e)
    }
  }

  get serverUrl() {
    return 'opencode-sdk://in-process'
  }

  onConnectionChange(cb: (connected: boolean) => void): () => void {
    this.connectionChangeHandlers.add(cb)
    return () => this.connectionChangeHandlers.delete(cb)
  }

  // === 事件订阅 ===

  on(eventType: string, handler: EventHandler): () => void {
    if (eventType === '*') {
      this.wildcardHandlers.add(handler)
      return () => this.wildcardHandlers.delete(handler)
    }
    let set = this.handlers.get(eventType)
    if (!set) {
      set = new Set()
      this.handlers.set(eventType, set)
    }
    set.add(handler)
    return () => {
      set!.delete(handler)
      if (set!.size === 0) this.handlers.delete(eventType)
    }
  }

  // === Session API ===

  async listSessions(opts?: { archived?: boolean }): Promise<SessionInfo[]> {
    const list = await this.api().sessionList(opts)
    return (Array.isArray(list) ? list : []).map(mapSession)
  }

  async createSession(opts?: { title?: string; parentID?: string; directory?: string }): Promise<SessionInfo> {
    // 内核可能还没起来（冷启动）：先确认它活着，别把「新建」变成静默失败
    await this.ensureReady()
    return mapSession(
      await this.api().sessionCreate({
        title: opts?.title,
        parentID: opts?.parentID,
        directory: opts?.directory,
      }),
    )
  }

  // 会话移到另一个项目目录：内核切 cwd 并记录 location-switched
  async moveSession(sessionID: string, directory: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.api().sessionMove({ sessionID, directory })
    if (r && r.ok === false) return { ok: false, error: r.error || '移动失败' }
    return { ok: true }
  }

  async listProjects(): Promise<{ ok: boolean; data: KernelProject[]; error?: string }> {
    const r = await this.api().projectList()
    const data = Array.isArray(r?.data) ? r.data : []
    return { ok: r?.ok !== false, data, error: r?.error }
  }

  async updateProject(
    projectID: string,
    data: { name?: string },
  ): Promise<{ ok: boolean; data?: KernelProject | null; error?: string }> {
    return this.api().projectUpdate({ projectID, ...data })
  }

  async getSession(sessionID: string): Promise<SessionInfo> {
    return mapSession(await this.api().sessionGet(sessionID))
  }

  async updateSession(
    sessionID: string,
    data: { title?: string; permissions?: KernelPermissionRule[]; archived?: boolean },
  ): Promise<SessionInfo> {
    // 只带这次真正要改的键：内核对未知 / undefined 键会按入参校验拒掉
    const payload: Record<string, unknown> = {}
    if (data?.title !== undefined) payload.title = data.title
    if (data?.permissions !== undefined) payload.permissions = data.permissions
    if (data?.archived !== undefined) payload.archived = data.archived
    return mapSession(await this.api().sessionUpdate(sessionID, payload))
  }

  async deleteSession(sessionID: string): Promise<void> {
    this.stopPoll(sessionID)
    this.snapshots.delete(sessionID)
    this.turnSentAt.delete(sessionID)
    this.turnDone.delete(sessionID)
    this.pollInGrace.delete(sessionID)
    this.inFlightTurns.delete(sessionID)
    await this.api().sessionDelete(sessionID)
  }

  // === Message / Prompt API ===

  async getMessages(sessionID: string, _opts?: { limit?: number; before?: string }): Promise<MessageWithParts[]> {
    // 全量回填会整体替换 store 里的消息：指纹一并清掉，让后续轮询重新对齐
    this.snapshots.delete(sessionID)
    const msgs = await this.api().sessionMessages(sessionID)
    return sortAscending(msgs)
      .map((m: any) => mapV2Message(m, sessionID))
      .filter(Boolean) as MessageWithParts[]
  }

  // 消息内容由这里的轮询独占：内核事件流里的文本 / 推理 / 工具事件不转发到渲染层
  // （主进程 opencodeEvents.cjs 只转发信号），所以回放整条消息快照是幂等的 —— part id 稳定，按 id 覆盖。
  // 工具条目也走这里：实测工具条目的 id（call_xxx）从 running 到 completed 不变，
  // 与重开会话回填历史时的 id 一致，卡片不会重复
  private polling = new Set<string>()
  // 正在提交中的非排队轮次（sendMessage / runCommand / compactSession）：防止 IPC 往返期间到达的 busy 覆写 turnSentAt
  private inFlightTurns = new Set<string>()
  // 轮询代数：deleteSession / disconnect 递增以立即终止正在等待的轮询
  private pollGen = new Map<string, number>()
  // 本轮发送时刻。内核每轮执行结束都会追加一条 idle 行且不清理旧行，
  // 所以只能认「本次发送之后创建」的那条，否则第二轮起第一拍就命中上一轮的 idle 提前收尾
  private turnSentAt = new Map<string, number>()
  // 已收到内核收尾信号（session.turn.done）或 session.error 的会话：
  // 权限被拒这类中断内核不落 idle 行，只能靠信号收尾
  private turnDone = new Set<string>()
  // 当前轮询已进入收到收尾信号后的 4.5s 宽限期（用于识别宽限期内紧接送达的排队新一轮）
  private pollInGrace = new Set<string>()
  // 收尾信号到达时叫醒正在等间隔的轮询
  private wakeups = new Map<string, () => void>()
  // 每个会话上次派发出去的内容指纹：这一拍没变就不再派发，
  // 避免每拍重建 store、整屏重渲染、markdown 重解析（原先 1.5s 一拍全量重放就是卡顿主因）
  private snapshots = new Map<string, { infos: Map<string, string>; parts: Map<string, string> }>()

  private startPoll(sessionID: string, forceRestart = false) {
    if (this.polling.has(sessionID)) {
      if (!forceRestart) return
      // 新一轮显式发送/命令/压缩：必须终止上一轮（可能仍处于 4.5s graceDeadline 宽限期）再启新一代，
      // 否则上一轮的 graceDeadline 到点会把刚发出的新一轮提前强行置 idle
      this.stopPoll(sessionID)
    }
    const gen = (this.pollGen.get(sessionID) ?? 0) + 1
    this.pollGen.set(sessionID, gen)
    this.polling.add(sessionID)
    void this.pollMessages(sessionID, gen)
  }

  private stopPoll(sessionID: string) {
    this.pollGen.set(sessionID, (this.pollGen.get(sessionID) ?? 0) + 1)
    this.polling.delete(sessionID)
    this.pollInGrace.delete(sessionID)
    this.wakeups.get(sessionID)?.()
    this.wakeups.delete(sessionID)
  }

  private snapshotFor(sessionID: string) {
    let snap = this.snapshots.get(sessionID)
    if (!snap) {
      snap = { infos: new Map(), parts: new Map() }
      this.snapshots.set(sessionID, snap)
    }
    return snap
  }

  // 返回这一拍是否真的有内容变化（轮询据此决定下一拍用哪档间隔）
  private dispatchList(list: any[], sessionID: string): boolean {
    const snap = this.snapshotFor(sessionID)
    let changed = false
    for (const m of list) {
      const mm = mapV2Message(m, sessionID)
      if (!mm) continue
      const infoKey = fingerprint(mm.info)
      if (snap.infos.get(mm.info.id) !== infoKey) {
        snap.infos.set(mm.info.id, infoKey)
        // SSEEventPayload 的字面量联合没收录 session.idle，运行时 handler 已注册 —— 此处按 any 派发
        this.dispatch({ type: 'message.updated', properties: { sessionID, info: mm.info } } as any)
        changed = true
      }
      for (const p of mm.parts) {
        const partKey = fingerprint(p)
        if (snap.parts.get(p.id) === partKey) continue
        snap.parts.set(p.id, partKey)
        this.dispatch({ type: 'message.part.updated', properties: { sessionID, part: p } } as any)
        changed = true
      }
    }
    return changed
  }

  // 等下一拍：正常按间隔睡，收到收尾信号会被立刻叫醒
  private sleepOrWake(sessionID: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeups.delete(sessionID)
        resolve()
      }, ms)
      this.wakeups.set(sessionID, () => {
        clearTimeout(timer)
        this.wakeups.delete(sessionID)
        resolve()
      })
    })
  }

  private emitIdle(sessionID: string) {
    // 直接通知订阅者而非走 dispatch，避免把自身重新加进 turnDone
    const payload = { type: 'session.idle', properties: { sessionID } } as any
    const typeHandlers = this.handlers.get('session.idle')
    if (typeHandlers) {
      for (const h of typeHandlers) {
        try { h(payload, { payload } as GlobalSSEEvent) } catch (e) { console.error('[OpencodeV2] handler error:', e) }
      }
    }
    for (const h of this.wildcardHandlers) {
      try { h(payload, { payload } as GlobalSSEEvent) } catch (e) { console.error('[OpencodeV2] wildcard error:', e) }
    }
  }

  private async pollMessages(sessionID: string, gen: number): Promise<void> {
    console.log(`[OpencodeV2] poll start ${sessionID}`)
    const pollStartedAt = Date.now()
    const deadline = pollStartedAt + POLL_MAX_DURATION_MS
    // 收到收尾信号后的宽限截止时间；0 = 还没收到
    let graceDeadline = 0
    let step = 0
    let first = true
    let settled = false
    // 每轮只记一次：用户最关心的「点了发送到出现第一个字」到底多久
    let loggedFirstContent = false
    while (Date.now() < deadline && this.pollGen.get(sessionID) === gen) {
      // 首拍立即；之后按退避间隔等（收尾信号若在上一拍期间已到则不睡，立刻补拍）
      if (!first && !this.turnDone.has(sessionID)) {
        await this.sleepOrWake(sessionID, POLL_INTERVAL_STEPS_MS[step])
      }
      if (this.pollGen.get(sessionID) !== gen) break
      first = false
      if (this.turnDone.delete(sessionID)) {
        graceDeadline = Date.now() + POLL_GRACE_MS
        this.pollInGrace.add(sessionID)
        // 收尾阶段固定用最慢一档：等内核把 idle 行和最后一段内容落盘
        step = POLL_INTERVAL_STEPS_MS.length - 1
      }
      try {
        // 内核列表按新→旧返回，必须按时间正序派发，否则 store 顺序颠倒（聊天顺序反转）
        const list = sortAscending(await this.api().sessionMessages(sessionID, { tail: POLL_TAIL_MESSAGES }))
        if (this.pollGen.get(sessionID) !== gen) break
        const changed = this.dispatchList(list, sessionID)
        if (changed && !loggedFirstContent) {
          loggedFirstContent = true
          const sentAt = this.turnSentAt.get(sessionID) ?? pollStartedAt
          console.log(
            `[OpencodeV2] 首个内容到达：发送后 ${Date.now() - sentAt}ms（轮询启动后 ${Date.now() - pollStartedAt}ms）`,
          )
        }
        if (changed) step = 0
        else if (step < POLL_INTERVAL_STEPS_MS.length - 1) step++
        const idleRow = findTurnIdle(list, this.turnSentAt.get(sessionID) ?? 0)
        if (idleRow) {
          console.log('[OpencodeV2] poll idle, outcome:', idleRow.outcome)
          settled = true
          this.emitIdle(sessionID)
          break
        }
      } catch (e) {
        console.warn('[OpencodeV2] poll tick error:', (e as any)?.message)
      }
      // 收到收尾事件后内核仍没落 idle 行（如权限被拒这类中断）：宽限期到就收尾
      if (graceDeadline && Date.now() >= graceDeadline) {
        settled = true
        this.emitIdle(sessionID)
        break
      }
    }
    // 跑满 deadline 超时退出（且非主动取消）：兜底置空闲，避免界面永久卡死在 busy
    if (!settled && this.pollGen.get(sessionID) === gen) {
      console.warn(`[OpencodeV2] poll deadline reached for ${sessionID}, forcing idle`)
      this.emitIdle(sessionID)
    }
    if (this.pollGen.get(sessionID) === gen) {
      this.polling.delete(sessionID)
      this.pollInGrace.delete(sessionID)
      this.wakeups.delete(sessionID)
    }
    console.log(`[OpencodeV2] poll end ${sessionID}`)
  }

  async sendMessage(sessionID: string, parts: PartInput[], opts?: EngineSendMessageOptions): Promise<void> {
    // v2 prompt 收 text + files：text part 拼成正文；file part（data: 内联图片 / file:// 路径）
    // 映射成 SDK 的 files 数组（uri 必填，name 可选）。此前只取 text，附件被静默丢弃。
    const text = parts
      .map((p: any) => (p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
    const files = parts
      .filter((p: any) => p.type === 'file' && typeof p.url === 'string' && p.url.length > 0)
      .map((p: any) => ({ uri: p.url as string, name: typeof p.filename === 'string' ? p.filename : undefined }))
    // 先记下本轮时刻再发：idle 行只可能晚于这一刻创建，上一轮遗留的 idle 行因此被忽略。
    // 发送失败则恢复原值，别让仍在运行的上一轮轮询认错轮次
    // 排队消息（delivery: 'queue'）不开启新一轮：内核只是把它放进 inbox，等当前这一轮跑完才发。
    // 这时不能推进 turnSentAt、也不能起轮询 —— 否则当前这一轮的 idle 行会被误当成排队消息那一轮的收尾
    const queued = opts?.delivery === 'queue'
    const prevSentAt = queued ? undefined : this.turnSentAt.get(sessionID)
    const wasDone = queued ? false : this.turnDone.delete(sessionID)
    if (!queued) {
      this.turnSentAt.set(sessionID, Date.now())
      this.inFlightTurns.add(sessionID)
    }
    try {
      await this.api().sessionPrompt({
        sessionID,
        text,
        files: files.length > 0 ? files : undefined,
        model: opts?.model ? { providerID: opts.model.providerID, modelID: opts.model.modelID } : undefined,
        // @ 提及的技能：只带 id（mention 可选，文本里的 @name 才是模型真正看到的）
        skills: opts?.skills?.length ? opts.skills.map((s) => ({ id: s.id })) : undefined,
        delivery: opts?.delivery,
      })
    } catch (e) {
      if (!queued) {
        if (prevSentAt === undefined) this.turnSentAt.delete(sessionID)
        else this.turnSentAt.set(sessionID, prevSentAt)
        if (wasDone) this.turnDone.add(sessionID)
      }
      throw e
    } finally {
      if (!queued) this.inFlightTurns.delete(sessionID)
    }
    console.log(`[OpencodeV2] prompt committed ${sessionID}`)
    if (queued) return
    // prompt 返回即用户消息已提交；assistant 回复靠轮询补齐。
    // 强制重启新一代轮询，清掉上一轮可能残留的 graceDeadline 宽限期
    this.startPoll(sessionID, true)
  }

  async abortSession(sessionID: string): Promise<void> {
    await this.api().sessionAbort(sessionID)
  }

  // === 消息队列（session.inbox）===

  async listInbox(sessionID: string): Promise<InboxItem[]> {
    const r = await this.api().sessionInboxList(sessionID)
    return normalizeInboxList(r)
  }

  async cancelInbox(sessionID: string, inboxID: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const r = await this.api().sessionInboxCancel({ sessionID, inboxID })
      if (r && r.ok === false) return { ok: false, error: r.error }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  // === 检查点回滚（session.revert）===

  async stageRevert(sessionID: string, messageID: string, opts?: { files?: boolean }): Promise<RevertState> {
    const r = await this.api().sessionRevertStage({ sessionID, messageID, files: opts?.files })
    const norm = normalizeRevert((r as any)?.data ?? r)
    // 没有回滚点就没法画截断线、也没法 commit —— 当失败报出去，别静默当成功
    if (!norm) throw new Error('回滚失败：内核没有返回回滚点')
    return norm
  }

  async clearRevert(sessionID: string): Promise<void> {
    await this.api().sessionRevertClear(sessionID)
  }

  async commitRevert(sessionID: string): Promise<void> {
    await this.api().sessionRevertCommit(sessionID)
  }

  // === 提问表单（session.form）===

  async listForms(sessionID: string): Promise<FormInfo[]> {
    const r = await this.api().sessionFormList(sessionID)
    return normalizeFormList(r)
  }

  async getForm(sessionID: string, formID: string): Promise<FormDetail | null> {
    const r = await this.api().sessionFormGet({ sessionID, formID })
    return normalizeFormDetail((r as any)?.data ?? r)
  }

  async replyForm(sessionID: string, formID: string, answer: FormAnswer): Promise<FormActionResult> {
    try {
      const r = await this.api().sessionFormReply({ sessionID, formID, answer })
      if (r && r.ok === false) return { ok: false, error: r.error, code: r.code }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), code: classifyFormError(e) }
    }
  }

  async cancelForm(sessionID: string, formID: string, message?: string): Promise<FormActionResult> {
    try {
      const r = await this.api().sessionFormCancel({ sessionID, formID, message })
      if (r && r.ok === false) return { ok: false, error: r.error, code: r.code }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), code: classifyFormError(e) }
    }
  }

  // === Permission API ===

  async replyPermission(sessionID: string, permissionID: string, reply: PermissionReply, message?: string): Promise<void> {
    await this.api().permissionReply({ sessionID, requestID: permissionID, reply, message })
  }

  // === Skill API ===

  async listSkills(): Promise<SkillInfo[]> {
    const r = await this.api().skills()
    return (Array.isArray(r) ? r : []) as SkillInfo[]
  }

  // === Diff API ===

  async getSessionDiff(sessionID: string, opts?: { from?: string; to?: string; context?: number }): Promise<FileDiff[]> {
    const r = await this.api().sessionDiff({ sessionID, from: opts?.from, to: opts?.to, context: opts?.context })
    const list = Array.isArray(r) ? r : []
    // 内核形状 { file, patch, additions, deletions, status, more? } → 应用形状
    return list.map((d: any) => ({
      path: d?.file ?? '',
      content: d?.patch ?? '',
      type: d?.status,
      additions: d?.additions,
      deletions: d?.deletions,
      truncated: d?.more === true,
    }))
  }

  // === 已保存授权 ===

  async listSavedPermissions(): Promise<{ ok: boolean; data?: SavedPermission[]; error?: string }> {
    const r = await this.api().permissionSavedList()
    return { ok: !!r?.ok, data: Array.isArray(r?.data) ? r.data : [], error: r?.error }
  }

  async removeSavedPermission(id: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.api().permissionSavedRemove(id)
    return { ok: !!r?.ok, error: r?.error }
  }

  // === Agent / Provider API ===

  async listAgents(): Promise<AgentInfo[]> {
    const list = await this.listKernelAgents()
    return list.map((a) => ({
      id: a.name,
      name: a.name,
      model: typeof a.model === 'object' && a.model ? a.model : undefined,
    }))
  }

  async listKernelAgents(): Promise<KernelAgentInfo[]> {
    const r = await this.api().agents()
    return (Array.isArray(r) ? r : [])
      .filter((a: any) => a && typeof a.name === 'string')
      .map((a: any) => ({
        name: a.name,
        description: a.description,
        mode: a.mode,
        hidden: a.hidden === true,
        model: a.model,
      }))
  }

  async listProviders(): Promise<ProviderInfo[]> {
    const r = await this.api().providers()
    return (Array.isArray(r) ? r : []) as ProviderInfo[]
  }

  async listModels(): Promise<KernelModelInfo[]> {
    const r = await this.api().models()
    return (Array.isArray(r) ? r : []) as KernelModelInfo[]
  }

  async getDefaultModel(): Promise<KernelModelInfo | null> {
    const r = await this.api().modelDefault()
    return (r ?? null) as KernelModelInfo | null
  }

  async listCommands(): Promise<KernelCommandInfo[]> {
    const r = await this.api().commands()
    return (Array.isArray(r) ? r : []) as KernelCommandInfo[]
  }

  // 内核命令与 prompt 一样会起一轮执行：内容仍由轮询独占回放，
  // 所以这里要在提交前记下本轮时刻（idle 行只认这一时刻之后创建的），并在提交后起轮询
  async runCommand(sessionID: string, name: string, text = ''): Promise<{ ok: boolean; error?: string }> {
    const prevSentAt = this.turnSentAt.get(sessionID)
    const wasDone = this.turnDone.delete(sessionID)
    this.turnSentAt.set(sessionID, Date.now())
    this.inFlightTurns.add(sessionID)
    let r: { ok: boolean; error?: string }
    try {
      r = await this.api().sessionCommand({ sessionID, name, text })
    } catch (e) {
      if (prevSentAt === undefined) this.turnSentAt.delete(sessionID)
      else this.turnSentAt.set(sessionID, prevSentAt)
      if (wasDone) this.turnDone.add(sessionID)
      throw e
    } finally {
      this.inFlightTurns.delete(sessionID)
    }
    if (!r?.ok) {
      if (prevSentAt === undefined) this.turnSentAt.delete(sessionID)
      else this.turnSentAt.set(sessionID, prevSentAt)
      if (wasDone) this.turnDone.add(sessionID)
      return r
    }
    this.startPoll(sessionID, true)
    return r
  }

  async compactSession(sessionID: string): Promise<{ ok: boolean; error?: string }> {
    const prevSentAt = this.turnSentAt.get(sessionID)
    const wasDone = this.turnDone.delete(sessionID)
    this.turnSentAt.set(sessionID, Date.now())
    this.inFlightTurns.add(sessionID)
    let r: { ok: boolean; error?: string }
    try {
      r = await this.api().sessionCompact(sessionID)
    } catch (e) {
      if (prevSentAt === undefined) this.turnSentAt.delete(sessionID)
      else this.turnSentAt.set(sessionID, prevSentAt)
      if (wasDone) this.turnDone.add(sessionID)
      throw e
    } finally {
      this.inFlightTurns.delete(sessionID)
    }
    if (!r?.ok) {
      if (prevSentAt === undefined) this.turnSentAt.delete(sessionID)
      else this.turnSentAt.set(sessionID, prevSentAt)
      if (wasDone) this.turnDone.add(sessionID)
      return { ok: false, error: r?.error }
    }
    this.startPoll(sessionID, true)
    return { ok: true }
  }

  async forkSession(sessionID: string): Promise<{ ok: boolean; data?: any; error?: string }> {
    const r = await this.api().sessionFork(sessionID)
    return { ok: r.ok, data: r.data, error: r.error }
  }

  async switchAgent(sessionID: string, agent: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.api().switchAgent(sessionID, agent)
    return { ok: r.ok, error: r.error }
  }

  // === PTY（终端）API ===

  async listPtys(): Promise<any[]> {
    throw new Error('终端 PTY 在当前内核（opencode-v2）下不可用')
  }

  async createPty(_opts?: { shell?: string; cwd?: string; env?: Record<string, string> }): Promise<{ id: string }> {
    throw new Error('终端 PTY 在当前内核（opencode-v2）下不可用')
  }

  connectPty(_ptyID: string): WebSocket {
    throw new Error('终端 PTY 在当前内核（opencode-v2）下不可用')
  }

  async deletePty(_ptyID: string): Promise<void> {
    throw new Error('终端 PTY 在当前内核（opencode-v2）下不可用')
  }

  // === Auth API ===

  async setAuth(providerID: string, apiKey: string): Promise<void> {
    // host 侧按配置变化决定是否重启（无变化不重启）——这里不能再 notify(false)，
    // 否则启动期 connectToServer 的 setAuth 循环会把 store 反复打回 disconnected（离线横幅误报的根源）
    const r = await this.api().setAuth(providerID, apiKey)
    // 配置文件读不出来 / 不是合法 JSONC 时主进程不会落盘：抛出去让调用方记日志，别装作同步成功
    if (!r?.ok) throw new Error(r?.error || '内核配置同步失败')
  }

  /**
   * 批量同步全部 Key（启动路径用）。
   * 单个 setAuth 每次都要解密全部 Key + 重写一遍 opencode.jsonc，
   * 逐个 Provider 调就是 N 倍开销；这里一次 IPC 搞定。
   */
  async syncKeys(keys: Record<string, string>): Promise<void> {
    const r = await this.api().syncKeys(keys)
    if (!r?.ok) throw new Error(r?.error || '内核配置同步失败')
  }

  async removeAuth(providerID: string): Promise<void> {
    // 走专用 IPC：显式摘掉 opencode.jsonc 里该 provider 的 apiKey（顶层与 options 两种写法），
    // 不依赖 appManagedProviders 记账 —— 此前借道 setAuth(providerID, '') 同步，
    // 应用没记过账的凭据删不掉，而且失败被静默吞掉（配置写不进去也没人知道）
    const r = await this.api().removeAuth(providerID)
    if (!r?.ok) throw new Error(r?.error || '内核凭据删除失败')
  }

  // === Health ===

  async health(): Promise<HealthResponse> {
    const r = await this.api().ensureHost()
    return { healthy: r.ok === true } as HealthResponse
  }

  async isAvailable(): Promise<boolean> {
    if (!isElectron()) return false
    try {
      const r = await this.api().ensureHost()
      return r.ok === true
    } catch {
      return false
    }
  }
}
