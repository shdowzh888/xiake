// 模型选择器的目录合并规则（纯逻辑，便于单测）
//
// 启动时会有两路目录同时在路上：
//   · 内核目录（model.list）：唯一可信的目录，缺省免费模型只能从它里面挑；
//   · 兜底目录（模板 / 动态拉取）：内核目录拿不到时才用，要发网络请求、可能很慢。
// 旧请求晚完成时不能拿兜底目录盖掉已经拿到的内核目录 —— 真机实测过这个坑：
// 启动后模型其实已经自动选好，界面却显示「选择模型」、弹层里只剩模板模型。

export interface PickerOptionLike {
  source: 'kernel' | 'dynamic' | 'template'
}

/** 内核目录优先：next 里有内核条目就用 next，否则沿用上次保留的内核目录 */
export function pickAppliedOptions<T extends PickerOptionLike>(next: T[], lastKernel: T[]): T[] {
  if (next.some((o) => o.source === 'kernel')) return next
  return lastKernel.length > 0 ? lastKernel : next
}
