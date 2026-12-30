// 权限确认对话框
// 当 agent 请求执行敏感操作时，显示此对话框让用户确认
// 渲染在消息区内部、贴着输入框上沿：不遮挡输入框，也不会盖住窗口右下角的其它浮层

import type { PermissionRequest } from '@/lib/xiakeTypes'
import { useChatStore } from '@/stores/chatStore'
import { Shield, ShieldCheck, ShieldX, Terminal, FileText, Eye, MessageCircleQuestion } from 'lucide-react'
import Button from '@/components/ui/Button'

export default function PermissionDialog() {
  const permissionRequests = useChatStore((s) => s.permissionRequests)
  const replyPermission = useChatStore((s) => s.replyPermission)

  // 收集所有未处理的权限请求
  const allRequests = Object.values(permissionRequests).flat()
  if (allRequests.length === 0) return null

  return (
    <div className="absolute inset-x-0 bottom-3 z-30 flex justify-center px-4 pointer-events-none">
      <div className="pointer-events-auto w-full max-w-[28rem] flex flex-col gap-2">
        {allRequests.map((req) => (
          <PermissionCard key={req.id} request={req} onReply={(reply) => replyPermission(req.sessionID, req.id, reply)} />
        ))}
      </div>
    </div>
  )
}

/** 根据权限类型渲染图标（直接返回元素，避免 render 期内把动态函数当组件调用） */
function renderPermissionIcon(permission: string) {
  if (permission.includes('question')) return <MessageCircleQuestion size={16} strokeWidth={1.75} />
  if (permission.includes('bash') || permission.includes('shell') || permission.includes('exec')) {
    return <Terminal size={16} strokeWidth={1.75} />
  }
  if (permission.includes('write') || permission.includes('create')) return <FileText size={16} strokeWidth={1.75} />
  if (permission.includes('read')) return <Eye size={16} strokeWidth={1.75} />
  return <Shield size={16} strokeWidth={1.75} />
}

function PermissionCard({ request, onReply }: { request: PermissionRequest; onReply: (reply: 'once' | 'always' | 'reject') => void }) {
  const { permission, patterns, tool } = request

  // 从 patterns 提取目标信息
  const target = patterns.length > 0 ? patterns.join(', ') : ''
  const toolName = tool ? `工具调用: ${tool.callID.slice(0, 8)}…` : ''

  return (
    <div className="animate-slide-up overflow-hidden rounded-2xl bg-mc-surface shadow-mc-popover">
      {/* Body */}
      <div className="flex items-start gap-3 px-4 pt-4 pb-1">
        <span className="w-8 h-8 rounded-[10px] bg-mc-accent/10 text-mc-accent flex items-center justify-center shrink-0">
          {renderPermissionIcon(permission)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-mc-text">需要你的确认</div>
          <p className="mt-1 text-xs leading-relaxed text-mc-text-secondary">
            {permission === 'question' ? (
              <>
                Agent 想<span className="font-medium text-mc-text">向你提问</span>（question）
              </>
            ) : (
              <>
                Agent 想执行 <span className="font-medium text-mc-text">{permission}</span>
              </>
            )}
          </p>
          {target && (
            <pre className="mt-2 rounded-lg bg-mc-elevated px-2.5 py-1.5 text-xs font-mono text-mc-text whitespace-pre-wrap break-all max-h-24 overflow-y-auto">
              {target}
            </pre>
          )}
          {toolName && (
            <div className="mt-1.5 text-2xs text-mc-text-muted">{toolName}</div>
          )}
        </div>
      </div>

      {/* Actions — 主操作「仅本次」放最右（与系统弹窗惯例一致），「拒绝」放最左拉开距离 */}
      <div className="flex items-center justify-end gap-2 px-4 pb-3.5 pt-2.5">
        <Button variant="ghost" size="sm" onClick={() => onReply('reject')} icon={<ShieldX size={11} />}>
          拒绝
        </Button>
        <Button variant="secondary" size="sm" onClick={() => onReply('always')} icon={<ShieldCheck size={11} />}>
          始终
        </Button>
        <Button variant="brand" size="sm" onClick={() => onReply('once')} icon={<Shield size={11} />}>
          仅本次
        </Button>
      </div>
    </div>
  )
}
