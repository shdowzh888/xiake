// MCP 服务器视图 — 配置管理（opencode.jsonc 的 mcp 字段）+ 运行时状态与资源目录
// 数据源：主进程 engine:mcp:* IPC；headers / environment 的值留在主进程，渲染层只拿到布尔位；
// 运行时状态 / 资源目录走 SDK 的 mcp.list / mcp.resource.catalog / experimental.mcp.connect|disconnect，
// 并订阅 mcp.status.changed / mcp.resources.changed 事件实时刷新。
//
// 视觉：顶栏在底材层，列表在内容面；状态只由状态点表达，颜色不参与装饰。

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { isElectron, getAPI } from '@/lib/ipc'
import { Plug, Plus, Trash2, RefreshCw, Terminal, Globe, Link2, Unlink, ChevronRight, FolderOpen } from 'lucide-react'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import Input from '@/components/ui/Input'
import EmptyHint from '@/components/ui/EmptyHint'
import Spinner from '@/components/ui/Spinner'
import ViewHeader from '@/components/ui/ViewHeader'
import Switch from '@/components/ui/Switch'
import StatusDot from '@/components/ui/StatusDot'
import Disclosure from '@/components/ui/Disclosure'
import { useUIStore } from '@/stores/uiStore'
import type {
  McpServerConfig,
  McpRuntimeServer,
  McpRuntimeStatus,
  McpResourceItem,
  McpResourceTemplateItem,
} from '@/lib/xiakeTypes'

const STATUS_META: Record<
  McpRuntimeStatus['status'],
  { label: string; tone: 'success' | 'warning' | 'error' | 'muted'; pulse?: boolean }
> = {
  connected: { label: '已连接', tone: 'success' },
  pending: { label: '连接中', tone: 'warning', pulse: true },
  disabled: { label: '已停用', tone: 'muted' },
  failed: { label: '连接失败', tone: 'error' },
  needs_auth: { label: '需要授权', tone: 'warning' },
}

export default function McpView() {
  const addToast = useUIStore((s) => s.addToast)
  const [servers, setServers] = useState<McpServerConfig[]>([])
  const [runtimeMap, setRuntimeMap] = useState<Record<string, McpRuntimeServer>>({})
  const [runtimeOnline, setRuntimeOnline] = useState(false)
  const [resources, setResources] = useState<McpResourceItem[]>([])
  const [templates, setTemplates] = useState<McpResourceTemplateItem[]>([])
  const [expandedResources, setExpandedResources] = useState<Record<string, boolean>>({})
  const [configPath, setConfigPath] = useState('')
  const [loading, setLoading] = useState(() => isElectron())
  const [busyName, setBusyName] = useState<string | null>(null)
  const [confirmName, setConfirmName] = useState<string | null>(null)
  const [addModalOpen, setAddModalOpen] = useState(false)
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Form state
  const [formName, setFormName] = useState('')
  const [formType, setFormType] = useState<'local' | 'remote'>('local')
  const [formCommand, setFormCommand] = useState('')
  const [formUrl, setFormUrl] = useState('')

  const loadRuntime = useCallback(async () => {
    if (!isElectron()) return
    try {
      const api = getAPI().engine
      const [statusRes, resRes] = await Promise.all([
        api.mcpStatus().catch(() => ({ ok: false, servers: [] as McpRuntimeServer[] })),
        api.mcpResources().catch(() => ({
          ok: false,
          resources: [] as McpResourceItem[],
          templates: [] as McpResourceTemplateItem[],
        })),
      ])
      if (statusRes.ok) {
        const next: Record<string, McpRuntimeServer> = {}
        for (const s of statusRes.servers ?? []) {
          if (s?.name) next[s.name] = s
        }
        setRuntimeMap(next)
        setRuntimeOnline(true)
      } else {
        setRuntimeOnline(false)
      }
      if (resRes.ok) {
        setResources(resRes.resources ?? [])
        setTemplates(resRes.templates ?? [])
      }
    } catch {
      setRuntimeOnline(false)
    }
  }, [])

  // silent：保存后的回读不闪「加载中」，避免列表看起来像没刷新
  const loadServers = useCallback(
    async (silent = false) => {
      if (!isElectron()) {
        setLoading(false)
        return
      }
      if (!silent) setLoading(true)
      try {
        const [r] = await Promise.all([getAPI().engine.mcpList(), loadRuntime()])
        if (r.ok) {
          setServers(r.servers ?? [])
          setConfigPath(r.path ?? '')
        } else {
          addToast(r.error ?? '读取 MCP 配置失败', 'error')
        }
      } catch (e) {
        addToast(e instanceof Error ? e.message : '读取 MCP 配置失败', 'error')
      }
      if (!silent) setLoading(false)
    },
    [addToast, loadRuntime],
  )

  // 首次挂载异步拉取，避免在 effect 顶层同步 setState
  useEffect(() => {
    const id = window.setTimeout(() => {
      void loadServers()
    }, 0)
    return () => window.clearTimeout(id)
  }, [loadServers])

  // 订阅内核 MCP 状态 / 资源变更事件，自动防抖刷新运行时视图
  useEffect(() => {
    if (!isElectron()) return
    const unsub = getAPI().engine.onEvent((payload) => {
      const t = payload?.type
      if (t !== 'mcp.status.changed' && t !== 'mcp.resources.changed' && t !== 'server.connected') return
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = setTimeout(() => {
        void loadRuntime()
      }, 200)
    })
    return () => {
      unsub()
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
    }
  }, [loadRuntime])

  // 按服务器分组资源与模板
  const resourcesByServer = useMemo(() => {
    const map = new Map<string, { resources: McpResourceItem[]; templates: McpResourceTemplateItem[] }>()
    for (const r of resources) {
      const bucket = map.get(r.server) ?? { resources: [], templates: [] }
      bucket.resources.push(r)
      map.set(r.server, bucket)
    }
    for (const tpl of templates) {
      const bucket = map.get(tpl.server) ?? { resources: [], templates: [] }
      bucket.templates.push(tpl)
      map.set(tpl.server, bucket)
    }
    return map
  }, [resources, templates])

  // 运行时额外发现的服务器（例如由插件/集成注册、不在 opencode.jsonc 的 mcp 字段里）
  const runtimeOnlyServers = useMemo(() => {
    const configured = new Set(servers.map((s) => s.name))
    return Object.values(runtimeMap).filter((rt) => !configured.has(rt.name))
  }, [servers, runtimeMap])

  const connectedCount = useMemo(
    () => Object.values(runtimeMap).filter((s) => s.status?.status === 'connected').length,
    [runtimeMap],
  )

  const resetAddForm = () => {
    setFormName('')
    setFormType('local')
    setFormCommand('')
    setFormUrl('')
  }

  const handleAdd = async () => {
    if (!isElectron() || busyName !== null) return
    const name = formName.trim()
    if (!name) return
    setBusyName(name)
    try {
      const r = await getAPI().engine.mcpSave({
        name,
        type: formType,
        command: formType === 'local' ? formCommand : undefined,
        url: formType === 'remote' ? formUrl : undefined,
        enabled: true,
      })
      if (!r.ok) {
        addToast(r.error ?? '添加失败', 'error')
        return
      }
      setAddModalOpen(false)
      resetAddForm()
      addToast(r.restarted ? '已写入 ' + name + '，内核已重启生效' : '已写入 ' + name, 'success')
    } catch (e) {
      addToast(e instanceof Error ? e.message : '添加失败', 'error')
    } finally {
      setBusyName(null)
      // 无论成败都回读配置文件：保存会重启内核，IPC 回复可能丢失，列表不能停在旧状态
      await loadServers(true)
    }
  }

  const handleToggle = async (server: McpServerConfig) => {
    if (!isElectron() || busyName !== null) return
    setBusyName(server.name)
    try {
      const r = await getAPI().engine.mcpSave({ name: server.name, enabled: !server.enabled })
      if (!r.ok) {
        addToast(r.error ?? '切换失败', 'error')
        return
      }
      const verb = server.enabled ? ' 已停用' : ' 已启用'
      addToast(server.name + verb + (r.restarted ? '，内核已重启生效' : ''), 'success')
    } catch (e) {
      addToast(e instanceof Error ? e.message : '切换失败', 'error')
    } finally {
      setBusyName(null)
      await loadServers(true)
    }
  }

  const handleDelete = async (server: McpServerConfig) => {
    if (!isElectron() || busyName !== null) return
    setBusyName(server.name)
    try {
      const r = await getAPI().engine.mcpRemove(server.name)
      if (!r.ok) {
        addToast(r.error ?? '删除失败', 'error')
        return
      }
      setConfirmName(null)
      addToast('已删除 ' + server.name + (r.restarted ? '，内核已重启生效' : ''), 'success')
    } catch (e) {
      addToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setBusyName(null)
      await loadServers(true)
    }
  }

  const handleConnectToggle = async (name: string, isConnected: boolean) => {
    if (!isElectron() || busyName !== null) return
    setBusyName(name)
    try {
      const api = getAPI().engine
      const r = isConnected ? await api.mcpDisconnect(name) : await api.mcpConnect(name)
      if (!r.ok) {
        addToast(r.error ?? (isConnected ? '断开失败' : '连接失败'), 'error')
        return
      }
      addToast(name + (isConnected ? ' 已断开连接' : ' 已发起连接'), 'success')
    } catch (e) {
      addToast(e instanceof Error ? e.message : (isConnected ? '断开失败' : '连接失败'), 'error')
    } finally {
      setBusyName(null)
      await loadRuntime()
    }
  }

  const toggleResources = (name: string) => {
    setExpandedResources((prev) => ({ ...prev, [name]: !prev[name] }))
  }

  const target = (s: McpServerConfig) => (s.type === 'local' ? (s.command ?? []).join(' ') : s.url ?? '')
  const totalCount = servers.length + runtimeOnlyServers.length

  const renderResourceDrawer = (serverName: string) => {
    const bucket = resourcesByServer.get(serverName)
    if (!bucket) return null
    const isOpen = !!expandedResources[serverName]
    return (
      <Disclosure open={isOpen} unmountOnClose>
        <div className='border-t border-mc-separator bg-mc-elevated/40 px-4 py-2.5 space-y-2'>
          {bucket.resources.length > 0 && (
            <div>
              <div className='mc-label text-mc-text-muted mb-1'>资源（{bucket.resources.length}）</div>
              <div className='space-y-1'>
                {bucket.resources.map((res) => (
                  <div key={res.uri} className='flex items-start justify-between gap-3 text-2xs'>
                    <div className='min-w-0'>
                      <span className='font-medium text-mc-text'>{res.name}</span>
                      {res.description && <span className='ml-1.5 text-mc-text-muted'>{res.description}</span>}
                      <div className='font-mono text-mc-text-muted truncate' title={res.uri}>
                        {res.uri}
                      </div>
                    </div>
                    {res.mimeType && (
                      <span className='shrink-0 rounded bg-mc-fill px-1.5 py-0.5 font-mono text-mc-text-muted'>
                        {res.mimeType}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {bucket.templates.length > 0 && (
            <div>
              <div className='mc-label text-mc-text-muted mb-1'>资源模板（{bucket.templates.length}）</div>
              <div className='space-y-1'>
                {bucket.templates.map((tpl) => (
                  <div key={tpl.uriTemplate} className='flex items-start justify-between gap-3 text-2xs'>
                    <div className='min-w-0'>
                      <span className='font-medium text-mc-text'>{tpl.name}</span>
                      {tpl.description && <span className='ml-1.5 text-mc-text-muted'>{tpl.description}</span>}
                      <div className='font-mono text-mc-text-muted truncate' title={tpl.uriTemplate}>
                        {tpl.uriTemplate}
                      </div>
                    </div>
                    {tpl.mimeType && (
                      <span className='shrink-0 rounded bg-mc-fill px-1.5 py-0.5 font-mono text-mc-text-muted'>
                        {tpl.mimeType}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Disclosure>
    )
  }

  return (
    <div className='flex flex-col h-full bg-mc-chrome'>
      <ViewHeader
        icon={Plug}
        tint='teal'
        title='MCP 服务器'
        sub={
          <span className='flex items-center gap-2'>
            <span className='tabular-nums'>
              {totalCount} 个{runtimeOnline ? ` · ${connectedCount} 已连接` : ''}
            </span>
            <span className='font-mono text-2xs'>{configPath || '~/.config/opencode/opencode.jsonc'}</span>
          </span>
        }
        actions={
          <>
            <Button variant='ghost' size='sm' icon={<RefreshCw size={12} />} onClick={() => loadServers()}>
              刷新
            </Button>
            <Button variant='secondary' size='sm' icon={<Plus size={12} />} onClick={() => setAddModalOpen(true)}>
              添加
            </Button>
          </>
        }
      />

      {/* 内容面：来源说明压成一行脚注，列表本身才是主角 */}
      <div className='flex-1 min-h-0 overflow-y-auto bg-mc-surface shadow-[inset_1px_0_0_var(--separator)]'>
        <div className='mx-auto w-full max-w-3xl px-6 pt-1 pb-6'>
          <p className='text-2xs text-mc-text-muted leading-relaxed'>
            配置由 OpenCode 内核加载；保存或删除后会自动重启内核生效，运行时支持单服重连与资源查看。环境变量与请求头等密钥字段请直接编辑该文件，本页不显示其内容。
          </p>

          {loading ? (
            <div className='flex items-center justify-center h-64'>
              <Spinner size={16} tone='muted' />
            </div>
          ) : totalCount === 0 ? (
            <div className='flex h-64'>
              <EmptyHint
                icon={Plug}
                title='暂无 MCP 服务器'
                description='点击「添加」把服务器写进 opencode.jsonc 的 mcp 字段'
                action={
                  <Button variant='brand' size='sm' icon={<Plus size={12} />} onClick={() => setAddModalOpen(true)}>
                    添加服务器
                  </Button>
                }
              />
            </div>
          ) : (
            <div className='mt-4 space-y-4'>
              {servers.length > 0 && (
                <div className='mc-group animate-rise'>
                  {servers.map((server) => {
                    const rt = runtimeMap[server.name]
                    const statusKey = rt?.status?.status
                    const meta = statusKey ? STATUS_META[statusKey] : null
                    const errMsg = rt?.status?.error
                    const isConnected = statusKey === 'connected'
                    const bucket = resourcesByServer.get(server.name)
                    const resCount = (bucket?.resources.length ?? 0) + (bucket?.templates.length ?? 0)
                    const resExpanded = !!expandedResources[server.name]

                    return (
                      <div key={server.name} className='border-t border-mc-separator first:border-t-0'>
                        <div className='mc-group-row'>
                          <span className={`mc-tile ${server.type === 'local' ? 'mc-tile-teal' : 'mc-tile-sky'}`}>
                            {server.type === 'local' ? (
                              <Terminal size={15} strokeWidth={1.75} />
                            ) : (
                              <Globe size={15} strokeWidth={1.75} />
                            )}
                          </span>
                          <div className='flex-1 min-w-0'>
                            <div className='flex items-center gap-2 flex-wrap'>
                              <h4 className='text-sm font-medium text-mc-text truncate'>{server.name}</h4>
                              {meta && (
                                <span className='inline-flex items-center gap-1 text-2xs text-mc-text-secondary'>
                                  <StatusDot tone={meta.tone} pulse={meta.pulse} />
                                  {meta.label}
                                </span>
                              )}
                              {server.hasEnvironment && (
                                <span className='text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded'>
                                  含环境变量
                                </span>
                              )}
                              {server.hasHeaders && (
                                <span className='text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded'>
                                  含请求头
                                </span>
                              )}
                              {resCount > 0 && (
                                <button
                                  type='button'
                                  onClick={() => toggleResources(server.name)}
                                  className='mc-press inline-flex items-center gap-1 rounded bg-mc-fill px-1.5 py-0.5 text-2xs text-mc-text-secondary hover:text-mc-text cursor-pointer'
                                  title='查看该服务器提供的资源'
                                >
                                  <FolderOpen size={10} />
                                  <span className='tabular-nums'>{resCount} 个资源</span>
                                  <ChevronRight
                                    size={10}
                                    className={`transition-transform duration-200 ${resExpanded ? 'rotate-90' : ''}`}
                                  />
                                </button>
                              )}
                            </div>
                            <p className='mt-0.5 text-2xs text-mc-text-muted truncate font-mono'>{target(server)}</p>
                            {errMsg && (
                              <p className='mt-0.5 text-2xs text-mc-error break-words leading-snug'>{errMsg}</p>
                            )}
                          </div>

                          {busyName === server.name && <Spinner size={12} tone='muted' />}

                          {/* 运行时单服重连 / 断开：不必重启整个宿主 */}
                          {runtimeOnline && server.enabled && (
                            <button
                              type='button'
                              onClick={() => handleConnectToggle(server.name, isConnected)}
                              disabled={busyName !== null}
                              className='mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-text hover:bg-mc-hover transition-colors cursor-pointer disabled:opacity-50'
                              title={isConnected ? '断开连接' : '重新连接'}
                              aria-label={`${isConnected ? '断开' : '连接'} ${server.name}`}
                            >
                              {isConnected ? (
                                <Unlink size={13} strokeWidth={1.75} />
                              ) : (
                                <Link2 size={13} strokeWidth={1.75} />
                              )}
                            </button>
                          )}

                          <Switch
                            checked={server.enabled}
                            disabled={busyName !== null}
                            onChange={() => handleToggle(server)}
                            label={`启用 ${server.name}`}
                          />

                          {confirmName === server.name ? (
                            <div className='flex items-center gap-1'>
                              <button
                                onClick={() => handleDelete(server)}
                                disabled={busyName !== null}
                                className='mc-press h-7 px-2.5 rounded-lg text-xs font-medium text-mc-error bg-mc-error/10 hover:bg-mc-error/20 transition-colors cursor-pointer disabled:opacity-50'
                              >
                                确认删除
                              </button>
                              <button
                                onClick={() => setConfirmName(null)}
                                disabled={busyName !== null}
                                className='mc-press h-7 px-2 rounded-lg text-xs text-mc-text-muted hover:text-mc-text hover:bg-mc-hover transition-colors cursor-pointer disabled:opacity-50'
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmName(server.name)}
                              disabled={busyName !== null}
                              className='mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-error hover:bg-mc-error/10 transition-colors cursor-pointer disabled:opacity-50'
                              title='删除'
                              aria-label={`删除 ${server.name}`}
                            >
                              <Trash2 size={13} strokeWidth={1.75} />
                            </button>
                          )}
                        </div>
                        {renderResourceDrawer(server.name)}
                      </div>
                    )
                  })}
                </div>
              )}

              {/* 运行时额外发现的内置 / 插件注册 MCP 服务器（只读状态 + 重连 + 资源查看） */}
              {runtimeOnlyServers.length > 0 && (
                <div className='space-y-1.5'>
                  <div className='mc-label px-1 text-mc-text-muted'>内核运行时发现（插件 / 集成）</div>
                  <div className='mc-group animate-rise'>
                    {runtimeOnlyServers.map((rt) => {
                      const statusKey = rt.status?.status
                      const meta = statusKey ? STATUS_META[statusKey] : null
                      const isConnected = statusKey === 'connected'
                      const bucket = resourcesByServer.get(rt.name)
                      const resCount = (bucket?.resources.length ?? 0) + (bucket?.templates.length ?? 0)
                      const resExpanded = !!expandedResources[rt.name]

                      return (
                        <div key={rt.name} className='border-t border-mc-separator first:border-t-0'>
                          <div className='mc-group-row'>
                            <span className='mc-tile mc-tile-indigo'>
                              <Plug size={15} strokeWidth={1.75} />
                            </span>
                            <div className='flex-1 min-w-0'>
                              <div className='flex items-center gap-2 flex-wrap'>
                                <h4 className='text-sm font-medium text-mc-text truncate'>{rt.title || rt.name}</h4>
                                {meta && (
                                  <span className='inline-flex items-center gap-1 text-2xs text-mc-text-secondary'>
                                    <StatusDot tone={meta.tone} pulse={meta.pulse} />
                                    {meta.label}
                                  </span>
                                )}
                                {resCount > 0 && (
                                  <button
                                    type='button'
                                    onClick={() => toggleResources(rt.name)}
                                    className='mc-press inline-flex items-center gap-1 rounded bg-mc-fill px-1.5 py-0.5 text-2xs text-mc-text-secondary hover:text-mc-text cursor-pointer'
                                  >
                                    <FolderOpen size={10} />
                                    <span className='tabular-nums'>{resCount} 个资源</span>
                                    <ChevronRight
                                      size={10}
                                      className={`transition-transform duration-200 ${resExpanded ? 'rotate-90' : ''}`}
                                    />
                                  </button>
                                )}
                              </div>
                              {rt.status?.error && (
                                <p className='mt-0.5 text-2xs text-mc-error break-words leading-snug'>
                                  {rt.status.error}
                                </p>
                              )}
                            </div>

                            {busyName === rt.name && <Spinner size={12} tone='muted' />}

                            <button
                              type='button'
                              onClick={() => handleConnectToggle(rt.name, isConnected)}
                              disabled={busyName !== null}
                              className='mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-text hover:bg-mc-hover transition-colors cursor-pointer disabled:opacity-50'
                              title={isConnected ? '断开连接' : '重新连接'}
                              aria-label={`${isConnected ? '断开' : '连接'} ${rt.name}`}
                            >
                              {isConnected ? (
                                <Unlink size={13} strokeWidth={1.75} />
                              ) : (
                                <Link2 size={13} strokeWidth={1.75} />
                              )}
                            </button>
                          </div>
                          {renderResourceDrawer(rt.name)}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Add server modal */}
      <Modal
        open={addModalOpen}
        onClose={() => {
          if (busyName !== null) return
          setAddModalOpen(false)
          resetAddForm()
        }}
        title='添加 MCP 服务器'
      >
        <div className='space-y-4'>
          <Input
            variant='box'
            label='名称'
            value={formName}
            onChange={(e) => setFormName(e.target.value)}
            placeholder='my-server'
          />
          <div className='space-y-1.5'>
            <label className='block text-xs font-medium text-mc-text-secondary'>类型</label>
            <div className='mc-segment-track inline-flex items-center p-[2px] rounded-lg'>
              {(['local', 'remote'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setFormType(t)}
                  className={`mc-press px-3 h-7 rounded-[6px] text-xs cursor-pointer ${
                    formType === t ? 'mc-segment-thumb text-mc-text font-medium' : 'text-mc-text-muted hover:text-mc-text'
                  }`}
                  aria-pressed={formType === t}
                >
                  {t === 'local' ? '本地（命令）' : '远程（URL）'}
                </button>
              ))}
            </div>
          </div>
          {formType === 'local' ? (
            <Input
              variant='box'
              label='命令'
              value={formCommand}
              onChange={(e) => setFormCommand(e.target.value)}
              placeholder='npx -y @some/mcp-server'
            />
          ) : (
            <Input
              variant='box'
              label='URL'
              value={formUrl}
              onChange={(e) => setFormUrl(e.target.value)}
              placeholder='http://localhost:3000/mcp'
            />
          )}
          <p className='text-2xs text-mc-text-muted leading-relaxed'>
            需要环境变量或请求头时，添加后直接编辑 opencode.jsonc 补全 —— 本页不展示也不改动这些字段。
          </p>
          <div className='flex justify-end gap-2'>
            <Button
              variant='ghost'
              size='sm'
              disabled={busyName !== null}
              onClick={() => {
                setAddModalOpen(false)
                resetAddForm()
              }}
            >
              取消
            </Button>
            <Button variant='brand' size='sm' onClick={handleAdd} disabled={!formName.trim() || busyName !== null}>
              添加
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
