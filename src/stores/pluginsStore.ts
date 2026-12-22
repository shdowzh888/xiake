// 插件全局状态 —— 设置页「插件」tab 的数据源
//
// 内核没有插件的安装 / 移除 / 启用 API：这些动作都落在 opencode.jsonc 的 plugins 数组上，
// 由主进程改写后重启内核生效。这里只做状态聚合、失败提示与回读。
//
// 两个数据源各管一件事：
//   plugins —— 内核当前加载到的插件（含状态与特性徽标）
//   entries —— opencode.jsonc 里 plugins 数组的原始条目，启用/禁用状态要从这里读

import { create } from 'zustand'
import { getAPI, isElectron } from '@/lib/ipc'
import { useUIStore } from '@/stores/uiStore'
import type { PluginConfigEntry, PluginInfo } from '@/lib/xiakeTypes'

/** 安装进行中时的 busy 哨兵：装之前还没有插件 id 可用 */
export const PLUGIN_INSTALL_BUSY = '__install__'

export interface PluginsState {
  plugins: PluginInfo[]
  /** opencode.jsonc 里 plugins 数组的原始条目 —— 禁用状态从这里读 */
  entries: PluginConfigEntry[]
  loading: boolean
  error: string | null
  checking: boolean
  /** 正在操作的插件 id（安装时用 PLUGIN_INSTALL_BUSY 哨兵） */
  busy: string | null
  /** 拉列表 + 配置；silent 用于写盘后的回读，不闪「加载中」 */
  load: (silent?: boolean) => Promise<boolean>
  /** 检查更新（内核只有全局检查，没有按插件查的接口） */
  check: () => Promise<boolean>
  /** 更新：内核按**包 target** 校验库存，传 id 会被拒（id 与包名常常不同） */
  update: (id: string, target?: string) => Promise<boolean>
  install: (input: string) => Promise<boolean>
  remove: (id: string, target?: string) => Promise<boolean>
  setEnabled: (id: string, enabled: boolean) => Promise<boolean>
}

/**
 * 被禁用的插件内核不会加载，plugin.list 里根本没有它 —— 但配置里的 '-id' 标记还在。
 * 不补这一条的话，用户禁用了插件就再也点不回来（列表里没这一行）。
 */
function mergeDisabled(loaded: PluginInfo[], entries: PluginConfigEntry[]): PluginInfo[] {
  const disabledIds = entries
    .filter((e): e is string => typeof e === 'string' && e.startsWith('-'))
    .map((e) => e.slice(1))
    .filter((id) => id && !loaded.some((p) => p.id === id))
  if (disabledIds.length === 0) return loaded
  return [
    ...loaded,
    ...disabledIds.map((id) => ({
      id,
      source: { type: 'package' as const, target: id },
      features: {},
      state: { status: 'active' as const },
    })),
  ]
}

let pluginsLoadSeq = 0

export const usePluginsStore = create<PluginsState>()((set, get) => {
  // 失败统一出口：写 error 给页面内联展示，再弹一次 toast
  const fail = (message: string): false => {
    set({ error: message })
    useUIStore.getState().addToast(message, 'error')
    return false
  }

  const ok = (message: string): true => {
    set({ error: null })
    useUIStore.getState().addToast(message, 'success')
    return true
  }

  return {
    plugins: [],
    entries: [],
    loading: false,
    error: null,
    checking: false,
    busy: null,

    load: async (silent = false) => {
      if (!isElectron()) {
        if (!silent) set({ loading: false })
        return false
      }
      const seq = ++pluginsLoadSeq
      if (!silent) set({ loading: true })
      try {
        const api = getAPI().engine.plugin
        const [listRes, cfgRes] = await Promise.all([api.list(), api.config()])
        if (seq !== pluginsLoadSeq) return false
        if (!listRes.ok) return fail(listRes.error ?? '读取插件列表失败')
        if (!cfgRes.ok) return fail(cfgRes.error ?? '读取插件配置失败')
        const entries = cfgRes.entries ?? []
        set({ plugins: mergeDisabled(listRes.data ?? [], entries), entries, error: null })
        return true
      } catch (e) {
        if (seq !== pluginsLoadSeq) return false
        return fail(e instanceof Error ? e.message : '读取插件列表失败')
      } finally {
        // 即使本次是 silent 刷新，只要它是最新请求且 loading 仍为 true（上一条非静默 load 被抢占跳过），也须收尾 loading
        if (seq === pluginsLoadSeq && get().loading) set({ loading: false })
      }
    },

    check: async () => {
      if (!isElectron() || get().checking) return false
      const seq = ++pluginsLoadSeq
      set({ checking: true })
      try {
        const r = await getAPI().engine.plugin.check()
        if (seq !== pluginsLoadSeq) return false
        if (!r.ok) return fail(r.error ?? '检查更新失败')
        const plugins = mergeDisabled(r.data ?? get().plugins, get().entries)
        set({ plugins, error: null })
        const outdated = plugins.filter((p) => p.source?.outdated).length
        useUIStore
          .getState()
          .addToast(
            outdated > 0 ? `发现 ${outdated} 个插件有新版本` : '所有插件都是最新版本',
            outdated > 0 ? 'info' : 'success',
          )
        return true
      } catch (e) {
        if (seq !== pluginsLoadSeq) return false
        return fail(e instanceof Error ? e.message : '检查更新失败')
      } finally {
        set({ checking: false })
        if (seq === pluginsLoadSeq && get().loading) set({ loading: false })
      }
    },

    update: async (id, target) => {
      if (!isElectron() || get().busy) return false
      set({ busy: id })
      try {
        // 内核 plugin.update 校验的是包 target（source.target），不是插件 id：
        // 传 id 会报「Plugin packages are not in the current server inventory」
        const r = await getAPI().engine.plugin.update([target || id])
        if (!r.ok) return fail(r.error ?? `更新插件 ${id} 失败`)
        ok(`插件 ${id} 已更新`)
        await get().load(true)
        return true
      } catch (e) {
        return fail(e instanceof Error ? e.message : `更新插件 ${id} 失败`)
      } finally {
        set({ busy: null })
      }
    },

    // 安装：直接传输入串，npm / git 规格 / 本地目录由后端解析
    install: async (input) => {
      const target = input.trim()
      if (!target) return fail('请填写插件包名或路径')
      if (!isElectron() || get().busy) return false
      set({ busy: PLUGIN_INSTALL_BUSY })
      try {
        const r = await getAPI().engine.plugin.install(target)
        if (!r.ok) return fail(r.error ?? `安装插件 ${target} 失败`)
        if (r.entries) set({ entries: r.entries })
        ok(
          r.changed === false
            ? `插件 ${target} 已在配置中，未做改动`
            : `插件 ${target} 已安装${r.restarted ? '，内核已重启生效' : ''}`,
        )
        await get().load(true)
        return true
      } catch (e) {
        return fail(e instanceof Error ? e.message : `安装插件 ${target} 失败`)
      } finally {
        set({ busy: null })
      }
    },

    remove: async (id, target) => {
      if (!isElectron() || get().busy) return false
      set({ busy: id })
      try {
        const r = await getAPI().engine.plugin.remove({ id, target })
        if (!r.ok) return fail(r.error ?? `移除插件 ${id} 失败`)
        if (r.entries) set({ entries: r.entries })
        ok(`插件 ${id} 已移除`)
        await get().load(true)
        return true
      } catch (e) {
        return fail(e instanceof Error ? e.message : `移除插件 ${id} 失败`)
      } finally {
        set({ busy: null })
      }
    },

    // 启用 / 禁用：后端按 opencode.jsonc 的 `-id` 约定改写
    setEnabled: async (id, enabled) => {
      if (!isElectron() || get().busy) return false
      set({ busy: id })
      try {
        const r = await getAPI().engine.plugin.setEnabled({ id, enabled })
        if (!r.ok) return fail(r.error ?? `${enabled ? '启用' : '禁用'}插件 ${id} 失败`)
        if (r.entries) set({ entries: r.entries })
        ok(`插件 ${id} 已${enabled ? '启用' : '禁用'}`)
        await get().load(true)
        return true
      } catch (e) {
        return fail(e instanceof Error ? e.message : `${enabled ? '启用' : '禁用'}插件 ${id} 失败`)
      } finally {
        set({ busy: null })
      }
    },
  }
})
