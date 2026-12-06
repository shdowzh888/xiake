// 设置 · Provider —— 免费模型：默认挑选规则 + 失效记录（可查看 / 一键清除）
//
// 失效记录落盘在 settings 键 free-model-failures（见 lib/freeModelState.ts）：
// 单个模型 / 整个 Provider 的失败记 24 小时，免费额度用完记 1 小时，过期自动重试。

import { useEffect, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import Button from '@/components/ui/Button'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import {
  FREE_MODEL_PREFERENCE,
  clearFreeFailures,
  initFreeModelState,
  listFreeFailures,
  type FreeFailureRecord,
} from '@/lib/freeModelState'

function remain(until: number): string {
  const ms = until - Date.now()
  if (ms <= 0) return '已过期'
  const mins = Math.round(ms / 60000)
  if (mins < 60) return `${mins} 分钟后重试`
  return `${Math.round(mins / 60)} 小时后重试`
}

export default function FreeModelsPanel() {
  const currentProvider = useChatStore((s) => s.currentProvider)
  const currentModel = useChatStore((s) => s.currentModel)
  const addToast = useUIStore((s) => s.addToast)
  const [records, setRecords] = useState<FreeFailureRecord[]>([])

  useEffect(() => {
    void initFreeModelState().then(() => setRecords(listFreeFailures()))
  }, [])

  const handleClear = () => {
    clearFreeFailures()
    setRecords(listFreeFailures())
    addToast('已清除失效记录，下次发送会重新试探', 'success')
  }

  const preference = FREE_MODEL_PREFERENCE.map((p) => p.label).join(' → ')

  return (
    <div>
      <h3 className="text-sm font-semibold text-mc-text mb-1">免费模型</h3>
      <p className="text-xs text-mc-text-muted mb-3">
        默认按「支持工具调用与推理 → {preference} → 其它」挑选；失效（下架 / 上游不可用 / 额度用完）时自动换下一个并提示。
      </p>
      <div className="mc-group">
        <div className="mc-group-row justify-between">
          <span className="text-sm text-mc-text">当前模型</span>
          <span className="text-xs font-mono text-mc-text-secondary truncate max-w-[60%]">
            {currentModel ? `${currentProvider}/${currentModel}` : '未选择'}
          </span>
        </div>
        <div className="mc-group-row block">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm text-mc-text">失效记录（{records.length}）</span>
            <Button size="sm" variant="ghost" onClick={handleClear} disabled={records.length === 0}>
              <RotateCcw size={12} />
              清除记录
            </Button>
          </div>
          {records.length === 0 ? (
            <p className="text-2xs text-mc-text-muted">没有失效记录：所有免费模型都还没撞过墙。</p>
          ) : (
            <ul className="space-y-2">
              {records.map((r) => (
                <li key={`${r.kind}:${r.key}`} className="text-2xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-mc-text truncate">{r.key}</span>
                    <span className="text-mc-text-muted shrink-0 tabular-nums">{remain(r.until)}</span>
                  </div>
                  {r.raw && (
                    <p className="text-mc-text-muted truncate mt-0.5" title={r.raw}>
                      {r.raw}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
