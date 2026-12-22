// 外观设置：界面字号 / 整页缩放 / 侧边栏 / 聊天显示开关
//
// 全部落本地 settings（主进程 settings 表），启动时 load() 读回并立刻应用。
// 「界面字号」以前只在设置页拖动时写 <html>，重启后不生效 —— 现在统一在这里应用。

import { create } from 'zustand'
import { isElectron, getAPI } from '@/lib/ipc'

export type ConvListWidth = 'narrow' | 'normal' | 'wide'
export const CONV_LIST_WIDTHS: Record<ConvListWidth, number> = { narrow: 220, normal: 268, wide: 320 }

export const FONT_SIZE_MIN = 12
export const FONT_SIZE_MAX = 18
export const UI_SCALE_MIN = 0.9
export const UI_SCALE_MAX = 1.25

const KEYS = {
  fontSize: 'fontSize',
  uiScale: 'ui-scale',
  sidebarVisible: 'sidebar-visible',
  convListVisible: 'conv-list-visible',
  convListWidth: 'conv-list-width',
  showActivity: 'show-activity',
  showToolCalls: 'show-tool-calls',
  showReasoning: 'show-reasoning',
} as const

interface AppearanceState {
  fontSize: number
  uiScale: number
  /** 图标轨（52px 导航）是否显示 */
  sidebarVisible: boolean
  /** 对话栏（项目 + 会话列表）是否显示 */
  convListVisible: boolean
  convListWidth: ConvListWidth
  /** 活动行：把一整轮的工具 / 思考 / 中间文本折成一行；关掉就只剩最终回答 */
  showActivity: boolean
  showToolCalls: boolean
  showReasoning: boolean
  loaded: boolean
  load: () => Promise<void>
  setFontSize: (n: number) => void
  setUiScale: (n: number) => void
  setSidebarVisible: (v: boolean) => void
  setConvListVisible: (v: boolean) => void
  setConvListWidth: (w: ConvListWidth) => void
  setShowActivity: (v: boolean) => void
  setShowToolCalls: (v: boolean) => void
  setShowReasoning: (v: boolean) => void
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function applyFontSize(px: number): void {
  document.documentElement.style.fontSize = `${px}px`
}

/**
 * 整页缩放。Electron 走 webContents.setZoomFactor（与浏览器缩放同一套机制，
 * fixed 定位 / 滚动条 / 100vh 都正确）；浏览器里退回 CSS zoom。
 */
function applyUiScale(scale: number): void {
  if (isElectron()) {
    document.documentElement.style.zoom = ''
    void getAPI().native.setZoomFactor(scale).catch(() => {})
    return
  }
  document.documentElement.style.zoom = String(scale)
}

function save(key: string, value: string): void {
  if (!isElectron()) return
  void getAPI().settings.set(key, value).catch(() => {})
}

const WIDTHS: ConvListWidth[] = ['narrow', 'normal', 'wide']

// 单飞加载 promise + 读取期间已被用户手动改过的键（防止旧落盘快照覆写刚调好的设置）
let appearanceLoadPromise: Promise<void> | null = null
const dirtyAppearanceKeys = new Set<keyof AppearanceState>()

export const useAppearanceStore = create<AppearanceState>()((set, get) => ({
  fontSize: 14,
  uiScale: 1,
  sidebarVisible: true,
  convListVisible: true,
  convListWidth: 'normal',
  showActivity: true,
  showToolCalls: true,
  showReasoning: true,
  loaded: false,

  load: async () => {
    if (get().loaded) return
    if (appearanceLoadPromise) return appearanceLoadPromise
    appearanceLoadPromise = (async () => {
      if (!isElectron()) {
        applyFontSize(get().fontSize)
        applyUiScale(get().uiScale)
        set({ loaded: true })
        return
      }
      const read = async (key: string): Promise<string | null> => {
        try {
          return await getAPI().settings.get(key)
        } catch {
          return null
        }
      }
      const [fontSize, uiScale, sidebarVisible, convListVisible, convListWidth, showActivity, showToolCalls, showReasoning] =
        await Promise.all([
          read(KEYS.fontSize),
          read(KEYS.uiScale),
          read(KEYS.sidebarVisible),
          read(KEYS.convListVisible),
          read(KEYS.convListWidth),
          read(KEYS.showActivity),
          read(KEYS.showToolCalls),
          read(KEYS.showReasoning),
        ])
      const cur = get()
      // 开关类「没写过」按默认开（true）处理：只有显式存了 'false' 才算关；读取期间已被用户改过的字段不覆盖
      const next = {
        fontSize: dirtyAppearanceKeys.has('fontSize') ? cur.fontSize : clamp(parseInt(fontSize ?? '', 10), FONT_SIZE_MIN, FONT_SIZE_MAX, 14),
        uiScale: dirtyAppearanceKeys.has('uiScale') ? cur.uiScale : clamp(parseFloat(uiScale ?? ''), UI_SCALE_MIN, UI_SCALE_MAX, 1),
        sidebarVisible: dirtyAppearanceKeys.has('sidebarVisible') ? cur.sidebarVisible : sidebarVisible !== 'false',
        convListVisible: dirtyAppearanceKeys.has('convListVisible') ? cur.convListVisible : convListVisible !== 'false',
        convListWidth: dirtyAppearanceKeys.has('convListWidth')
          ? cur.convListWidth
          : ((WIDTHS.includes(convListWidth as ConvListWidth) ? convListWidth : 'normal') as ConvListWidth),
        showActivity: dirtyAppearanceKeys.has('showActivity') ? cur.showActivity : showActivity !== 'false',
        showToolCalls: dirtyAppearanceKeys.has('showToolCalls') ? cur.showToolCalls : showToolCalls !== 'false',
        showReasoning: dirtyAppearanceKeys.has('showReasoning') ? cur.showReasoning : showReasoning !== 'false',
        loaded: true,
      }
      set(next)
      applyFontSize(next.fontSize)
      applyUiScale(next.uiScale)
    })().finally(() => {
      appearanceLoadPromise = null
    })
    return appearanceLoadPromise
  },

  setFontSize: (n) => {
    dirtyAppearanceKeys.add('fontSize')
    const v = clamp(Math.round(n), FONT_SIZE_MIN, FONT_SIZE_MAX, 14)
    set({ fontSize: v })
    applyFontSize(v)
    save(KEYS.fontSize, String(v))
  },

  setUiScale: (n) => {
    dirtyAppearanceKeys.add('uiScale')
    const v = clamp(Math.round(n * 100) / 100, UI_SCALE_MIN, UI_SCALE_MAX, 1)
    set({ uiScale: v })
    applyUiScale(v)
    save(KEYS.uiScale, String(v))
  },

  setSidebarVisible: (v) => {
    dirtyAppearanceKeys.add('sidebarVisible')
    set({ sidebarVisible: v })
    save(KEYS.sidebarVisible, String(v))
  },

  setConvListVisible: (v) => {
    dirtyAppearanceKeys.add('convListVisible')
    set({ convListVisible: v })
    save(KEYS.convListVisible, String(v))
  },

  setConvListWidth: (w) => {
    dirtyAppearanceKeys.add('convListWidth')
    set({ convListWidth: w })
    save(KEYS.convListWidth, w)
  },

  setShowActivity: (v) => {
    dirtyAppearanceKeys.add('showActivity')
    set({ showActivity: v })
    save(KEYS.showActivity, String(v))
  },

  setShowToolCalls: (v) => {
    dirtyAppearanceKeys.add('showToolCalls')
    set({ showToolCalls: v })
    save(KEYS.showToolCalls, String(v))
  },

  setShowReasoning: (v) => {
    dirtyAppearanceKeys.add('showReasoning')
    set({ showReasoning: v })
    save(KEYS.showReasoning, String(v))
  },
}))
