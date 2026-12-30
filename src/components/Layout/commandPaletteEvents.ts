// 命令面板跨组件唤醒事件（从 CommandPalette.tsx 拆出以保持 Fast Refresh 纯组件导出）

export const PALETTE_OPEN_EVENT = 'xiake:open-palette'

/** 标题栏的搜索条也走这里唤醒面板，保证只有一个入口 */
export type PaletteDrill = 'model' | 'agent' | 'command'

/** drill：直接打开某个二级列表（工具菜单里的「切换 Agent…」等）；不传就是根列表 */
export function openCommandPalette(drill?: PaletteDrill) {
  const detail = typeof drill === 'string' ? { drill } : undefined
  window.dispatchEvent(new CustomEvent(PALETTE_OPEN_EVENT, { detail }))
}
