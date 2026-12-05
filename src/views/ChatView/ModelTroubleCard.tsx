// 失败引导卡 — 本轮因为「没额度 / 凭据无效 / 没配模型」失败时，替掉那条空白的助手消息
//
// 内核失败后会留下一条没有任何 part 的助手消息，以前这里什么都不渲染，用户只看到一句红字。
// 现在把「发生了什么 + 下一步点哪里」直接放在对话里。

import { AlertTriangle, Settings, Cpu } from 'lucide-react'
import { needsModelSetup, type ChatErrorInfo } from '@/lib/errorTranslate'
import { goProviderSettings, openModelPicker } from '@/lib/guides'

export default function ModelTroubleCard({ info }: { info: ChatErrorInfo }) {
  const showSetup = needsModelSetup(info.category)

  return (
    <div className="rounded-xl border border-mc-error/25 bg-mc-error/10 px-3.5 py-3">
      <div className="flex items-start gap-2">
        <AlertTriangle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-mc-error" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-mc-text">{info.friendly}</p>
          {info.suggestion && (
            <p className="mt-1 text-xs leading-relaxed text-mc-text-secondary">{info.suggestion}</p>
          )}

          {showSetup && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                onClick={goProviderSettings}
                className="mc-press mc-cta inline-flex items-center gap-1.5 px-3 h-7 rounded-lg text-xs font-medium cursor-pointer"
              >
                <Settings size={12} strokeWidth={1.75} />
                配置 API Key / 登录账号
              </button>
              <button
                onClick={openModelPicker}
                className="mc-press inline-flex items-center gap-1.5 px-3 h-7 rounded-lg border border-mc-separator text-xs text-mc-text-secondary hover:text-mc-text hover:bg-mc-hover cursor-pointer"
              >
                <Cpu size={12} strokeWidth={1.75} />
                换个模型
              </button>
            </div>
          )}

          {info.raw && (
            <p className="mt-2 break-all text-2xs leading-relaxed text-mc-text-muted line-clamp-2" title={info.raw}>
              {info.raw}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
