// 引导动作 — 「没额度 / 没配模型」时各处（状态条、失败卡片、模型选择器空态）共用同一套跳转
// 集中在这里，避免每个组件各写一遍 setCurrentView + setSettingsTab

import { useUIStore } from '@/stores/uiStore'

/** 打开输入框工具栏上的模型选择器弹层 */
export const OPEN_MODEL_PICKER_EVENT = 'xiake:open-model-picker'

/** 去「设置 → Provider」：OpenCode 账号登录卡片与各 Provider 的 API Key 都在这一页 */
export function goProviderSettings() {
  const ui = useUIStore.getState()
  ui.setSettingsTab('providers')
  ui.setCurrentView('settings')
}

/** 打开模型选择器（状态条 / 失败卡片里的「换个模型」） */
export function openModelPicker() {
  window.dispatchEvent(new CustomEvent(OPEN_MODEL_PICKER_EVENT))
}

// === 会话级面板入口 ===
// 面板本体挂在 ChatView 上（弹层是 fixed 定位，不能塞进输入框那棵带裁剪的子树里），
// 触发方（工具菜单 / 会话列表）只发事件，两边互不耦合。

/** 本会话改动（diff） */
export const OPEN_SESSION_DIFF_EVENT = 'xiake:open-session-diff'
/** 权限与授权：本会话规则 + 已保存授权 */
export const OPEN_PERMISSIONS_EVENT = 'xiake:open-permissions'
/** 已归档会话 */
export const OPEN_ARCHIVED_EVENT = 'xiake:open-archived'
/** 新建对话：图标轨的 + 与对话栏共用同一个「选项目」入口 */
export const NEW_CHAT_PICKER_EVENT = 'xiake:new-chat-picker'

export function openSessionDiff() {
  window.dispatchEvent(new CustomEvent(OPEN_SESSION_DIFF_EVENT))
}

export function openPermissions() {
  window.dispatchEvent(new CustomEvent(OPEN_PERMISSIONS_EVENT))
}

/** 从别处触发「新建对话」：弹项目选择（没有项目时直接建） */
export function openNewChatPicker() {
  window.dispatchEvent(new CustomEvent(NEW_CHAT_PICKER_EVENT))
}

export function openArchivedSessions() {
  window.dispatchEvent(new CustomEvent(OPEN_ARCHIVED_EVENT))
}
