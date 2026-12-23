// 设置 · 外观 —— 主题 / 界面字号 / 整页缩放 / 侧边栏 / 聊天显示 / 后台运行
//
// 状态统一在 appearanceStore（落本地 settings，启动时读回并应用）。
// 「后台运行」仍写原来的 settings 键：主进程按下关闭按钮时读同一个键。

import { useEffect, useRef, useState } from 'react'
import { isElectron, getAPI } from '@/lib/ipc'
import { Monitor, Sun, Moon } from 'lucide-react'
import { useThemeStore, type ThemeId } from '@/stores/themeStore'
import {
  useAppearanceStore,
  CONV_LIST_WIDTHS,
  FONT_SIZE_MIN,
  FONT_SIZE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_MAX,
  type ConvListWidth,
} from '@/stores/appearanceStore'
import { useUIStore } from '@/stores/uiStore'
import Switch from '@/components/ui/Switch'

const KEEP_RUNNING_KEY = 'keep-running-in-background'

export default function AppearanceTab() {
  const { theme, resolvedTheme, setTheme } = useThemeStore()
  const fontSize = useAppearanceStore((s) => s.fontSize)
  const setFontSize = useAppearanceStore((s) => s.setFontSize)
  const uiScale = useAppearanceStore((s) => s.uiScale)
  const setUiScale = useAppearanceStore((s) => s.setUiScale)
  const sidebarVisible = useAppearanceStore((s) => s.sidebarVisible)
  const setSidebarVisible = useAppearanceStore((s) => s.setSidebarVisible)
  const convListVisible = useAppearanceStore((s) => s.convListVisible)
  const setConvListVisible = useAppearanceStore((s) => s.setConvListVisible)
  const convListWidth = useAppearanceStore((s) => s.convListWidth)
  const setConvListWidth = useAppearanceStore((s) => s.setConvListWidth)
  const showActivity = useAppearanceStore((s) => s.showActivity)
  const setShowActivity = useAppearanceStore((s) => s.setShowActivity)
  const showToolCalls = useAppearanceStore((s) => s.showToolCalls)
  const setShowToolCalls = useAppearanceStore((s) => s.setShowToolCalls)
  const showReasoning = useAppearanceStore((s) => s.showReasoning)
  const setShowReasoning = useAppearanceStore((s) => s.setShowReasoning)
  const [keepRunning, setKeepRunning] = useState(false)
  const keepRunningDirtyRef = useRef(false)

  // 读「后台运行」开关；值是字符串，脏值（'true ' 之类）按 trim 后再比；读取期间用户已切换则不覆盖
  useEffect(() => {
    if (!isElectron()) return
    let alive = true
    getAPI()
      .settings.get(KEEP_RUNNING_KEY)
      .then((val) => {
        if (!alive || keepRunningDirtyRef.current) return
        setKeepRunning((val ?? '').trim() === 'true')
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const handleKeepRunningChange = async (next: boolean) => {
    keepRunningDirtyRef.current = true
    setKeepRunning(next)
    if (!isElectron()) return
    try {
      await getAPI().settings.set(KEEP_RUNNING_KEY, next ? 'true' : 'false')
      useUIStore.getState().addToast(
        next ? '关闭窗口时将最小化到托盘' : '关闭窗口时将弹出退出确认框',
        'success',
      )
    } catch (e) {
      console.warn('[AppearanceTab] save keep-running setting failed:', e)
      setKeepRunning(!next)
      useUIStore.getState().addToast('设置保存失败', 'error')
    }
  }

  const themeOptions: { id: ThemeId; label: string; icon: typeof Monitor }[] = [
    { id: 'system', label: '跟随系统', icon: Monitor },
    { id: 'light', label: '浅色', icon: Sun },
    { id: 'dark', label: '深色', icon: Moon },
  ]

  const widthOptions: { id: ConvListWidth; label: string }[] = [
    { id: 'narrow', label: `窄 ${CONV_LIST_WIDTHS.narrow}px` },
    { id: 'normal', label: `标准 ${CONV_LIST_WIDTHS.normal}px` },
    { id: 'wide', label: `宽 ${CONV_LIST_WIDTHS.wide}px` },
  ]

  const scalePercent = Math.round(uiScale * 100)

  return (
    <div className="max-w-xl space-y-7">
      {/* 主题 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-1">主题</h3>
        <p className="text-xs text-mc-text-muted mb-3">
          当前应用：{resolvedTheme === 'dark' ? '深色' : '浅色'}
          {theme === 'system' && '（跟随系统）'}
        </p>
        <div className="mc-segment-track inline-flex items-center p-[2px] rounded-lg">
          {themeOptions.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTheme(id)}
              className={`mc-press flex items-center gap-1.5 px-3 h-7 rounded-[6px] text-xs cursor-pointer ${
                theme === id
                  ? 'mc-segment-thumb text-mc-text font-medium'
                  : 'text-mc-text-muted hover:text-mc-text'
              }`}
              aria-pressed={theme === id}
              aria-label={label}
            >
              <Icon size={13} strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>

        {/* 外观预览：一块按当前主题实时渲染的迷你窗口，切主题时立刻看得到差别 */}
        <div className="mt-4 mc-card p-3">
          <div className="flex gap-2 h-28">
            <div className="w-16 shrink-0 rounded-lg bg-mc-chrome p-1.5 space-y-1.5">
              <div className="h-2 w-8 rounded-full bg-mc-accent" />
              <div className="h-1.5 w-full rounded-full bg-mc-fill" />
              <div className="h-1.5 w-4/5 rounded-full bg-mc-fill" />
              <div className="h-1.5 w-3/5 rounded-full bg-mc-fill" />
            </div>
            <div className="flex-1 min-w-0 rounded-lg bg-mc-surface p-2 flex flex-col justify-between shadow-[inset_0_0_0_1px_var(--separator)]">
              <div className="space-y-1.5">
                <div className="h-1.5 w-3/4 rounded-full bg-mc-fill" />
                <div className="h-1.5 w-1/2 rounded-full bg-mc-fill" />
              </div>
              <div className="ml-auto h-4 w-24 rounded-full bg-mc-user-bubble" />
              <div className="h-6 rounded-[10px] bg-mc-chrome" />
            </div>
          </div>
        </div>
      </section>

      {/* 字号与缩放 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-3">字号与缩放</h3>
        <div className="mc-group">
          <div className="mc-group-row">
            <span className="text-sm text-mc-text flex-1">界面字号</span>
            <span className="text-xs text-mc-text bg-mc-fill px-2 py-0.5 rounded font-medium tabular-nums">{fontSize}px</span>
          </div>
          <div className="mc-group-row block">
            <input
              type="range"
              min={FONT_SIZE_MIN}
              max={FONT_SIZE_MAX}
              step={1}
              value={fontSize}
              onChange={(e) => setFontSize(parseInt(e.target.value, 10))}
              className="mc-range"
              aria-label="界面字号"
            />
            <div className="mt-1 flex justify-between text-2xs text-mc-text-muted tabular-nums">
              <span>{FONT_SIZE_MIN}px</span><span>14px</span><span>16px</span><span>{FONT_SIZE_MAX}px</span>
            </div>
          </div>
          <div className="mc-group-row block">
            <p className="text-mc-text-secondary leading-relaxed" style={{ fontSize: `${fontSize}px` }}>
              这是当前字号 {fontSize}px 的预览文字。The quick brown fox jumps over the lazy dog.
            </p>
          </div>

          <div className="mc-group-row">
            <span className="text-sm text-mc-text flex-1">界面缩放</span>
            <span className="text-xs text-mc-text bg-mc-fill px-2 py-0.5 rounded font-medium tabular-nums">{scalePercent}%</span>
          </div>
          <div className="mc-group-row block">
            <input
              type="range"
              min={UI_SCALE_MIN}
              max={UI_SCALE_MAX}
              step={0.05}
              value={uiScale}
              onChange={(e) => setUiScale(parseFloat(e.target.value))}
              className="mc-range"
              aria-label="界面缩放"
            />
            <div className="mt-1 flex justify-between text-2xs text-mc-text-muted tabular-nums">
              <span>90%</span><span>100%</span><span>110%</span><span>125%</span>
            </div>
            <p className="mt-2 text-2xs text-mc-text-muted leading-relaxed">
              整页等比缩放（与浏览器缩放同一套机制），与上面的字号互相独立：只想放大文字调字号，想整体放大调这里。
            </p>
          </div>
        </div>
      </section>

      {/* 侧边栏 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-1">侧边栏</h3>
        <p className="text-xs text-mc-text-muted mb-3">关掉图标轨后仍可用命令面板切换视图与进入设置。</p>
        <div className="mc-group">
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">图标轨</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">左侧 52px 导航：聊天 / 定时任务 / 记忆 / 技能 / MCP / 设置</div>
            </div>
            <Switch checked={sidebarVisible} onChange={setSidebarVisible} label="图标轨" />
          </div>
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">对话栏</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">项目与会话列表；关掉后聊天区占满</div>
            </div>
            <Switch checked={convListVisible} onChange={setConvListVisible} label="对话栏" />
          </div>
          <div className="mc-group-row block">
            <div className="text-sm text-mc-text mb-2">对话栏宽度</div>
            <div className="mc-segment-track inline-flex items-center p-[2px] rounded-lg">
              {widthOptions.map(({ id, label }) => (
                <button
                  key={id}
                  onClick={() => setConvListWidth(id)}
                  className={`mc-press px-3 h-7 rounded-[6px] text-xs cursor-pointer ${
                    convListWidth === id
                      ? 'mc-segment-thumb text-mc-text font-medium'
                      : 'text-mc-text-muted hover:text-mc-text'
                  }`}
                  aria-pressed={convListWidth === id}
                  aria-label={label}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 聊天显示 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-1">聊天显示</h3>
        <p className="text-xs text-mc-text-muted mb-3">控制一轮回答里「中间工作」怎么显示；最终回答始终显示。</p>
        <div className="mc-group">
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">活动行（调用链）</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">
                把一整轮的工具 / 思考 / 中间文本折成一行，可展开看时间线；关闭后只剩最终回答
              </div>
            </div>
            <Switch checked={showActivity} onChange={setShowActivity} label="活动行（调用链）" />
          </div>
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">工具调用</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">活动行展开后是否列出每条工具调用的输入与输出</div>
            </div>
            <Switch checked={showToolCalls} onChange={setShowToolCalls} label="工具调用" />
          </div>
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">思考过程</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">是否显示模型的思考链</div>
            </div>
            <Switch checked={showReasoning} onChange={setShowReasoning} label="思考过程" />
          </div>
        </div>
      </section>

      {/* 后台运行 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-1">后台运行</h3>
        <p className="text-xs text-mc-text-muted mb-3">关掉窗口不等于退出，应用可以在系统托盘里继续跑。</p>
        <div className="mc-group">
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">关闭窗口时最小化到托盘</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">
                开启后应用在后台继续运行，内核定时任务与后台任务不会中断；可在系统托盘图标上右键退出应用
              </div>
            </div>
            <Switch
              checked={keepRunning}
              onChange={handleKeepRunningChange}
              label="关闭窗口时最小化到托盘"
            />
          </div>
        </div>
      </section>
    </div>
  )
}
