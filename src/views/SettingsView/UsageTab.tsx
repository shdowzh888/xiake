// 设置 · 用量与额度 —— 内核 session.stats / usage.limits 的可视化
//
// 分四块：用量总览、工具调用、按模型分布、额度与预算。
// stats 支持按 sessionID 取单个会话，不传就是全局统计。
//
// 空态分两种，别混：
//   「内核没返回数据」—— stats / limits 为 null（内核没给或读取失败）
//   「真的是 0」—— 数据回来了但计数全是 0（确实还没用过）

import { useEffect, useState } from 'react'
import { Activity, AlertTriangle, Gauge, RefreshCw, Wallet } from 'lucide-react'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import StatusDot from '@/components/ui/StatusDot'
import { useUsageStore } from '@/stores/usageStore'
import type { TokenUsageInfo, UsageBudgetInfo, UsageMeter } from '@/lib/xiakeTypes'

/** token 计数：过万折成 k / M，跟聊天里的 ContextUsageBar 同一口径 */
function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

/** 成本：小于 1 分钱保留 4 位小数，再大就 2 位 */
function formatCost(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '—'
  if (n === 0) return '$0'
  if (n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}

/**
 * 额度百分比归一化：内核给的 percent 可能是 0–1 的比例，也可能是 0–100 的百分数。
 * 拿不准就按 <=1 视作比例、>1 视作百分数。
 */
function meterPercent(percent: number): { ratio: number; label: string } {
  const raw = Number.isFinite(percent) ? percent : 0
  const ratio = raw <= 1 ? raw : raw / 100
  const clamped = Math.max(0, Math.min(1, ratio))
  const pct = clamped * 100
  return { ratio: clamped, label: `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%` }
}

/** 时间戳 → 本地时间；无效值给 '—' */
function formatTime(ts: number | undefined): string {
  if (ts === undefined || !Number.isFinite(ts) || ts <= 0) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** token 合计 */
function totalTokens(t: TokenUsageInfo | undefined): number {
  if (!t) return 0
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
}

/** 一行「标签 — 数值」，左右对齐 */
function StatRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="mc-group-row justify-between gap-3">
      <span className="text-xs text-mc-text-secondary flex items-center gap-2 min-w-0">
        {label}
        {hint && <span className="text-2xs text-mc-text-muted">{hint}</span>}
      </span>
      <span className="text-xs text-mc-text tabular-nums shrink-0">{value}</span>
    </div>
  )
}

/** 额度 meter：细进度条 + 百分比 + 限流标记 + 重置时间 */
function MeterRow({ name, meter }: { name: string; meter: UsageMeter }) {
  const { ratio, label } = meterPercent(meter.percent)
  return (
    <div className="mc-group-row block">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-mc-text-secondary flex items-center gap-1.5">
          {name}
          {meter.limited && (
            <span className="text-2xs text-mc-warning bg-mc-warning/10 px-1.5 py-0.5 rounded">已限流</span>
          )}
        </span>
        <span className="text-xs text-mc-text tabular-nums shrink-0">{label}</span>
      </div>
      <div className="mt-1.5 h-1 w-full rounded-full bg-mc-fill overflow-hidden">
        <div
          className={`h-full rounded-full ${meter.limited ? 'bg-mc-warning' : 'bg-mc-accent'}`}
          style={{ width: `${(ratio * 100).toFixed(1)}%` }}
        />
      </div>
      <p className="mt-1 text-2xs text-mc-text-muted">重置时间：{formatTime(meter.resetsAt)}</p>
    </div>
  )
}

/** 预算条目 */
function BudgetRow({ budget }: { budget: UsageBudgetInfo }) {
  const limit = budget.limit ?? 0
  const spent = budget.spent ?? 0
  const ratio = limit > 0 ? Math.max(0, Math.min(1, spent / limit)) : 0
  const scope = [budget.scope, budget.per, budget.coverage].filter(Boolean).join(' · ')
  return (
    <div className="mc-group-row block">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-mc-text truncate min-w-0">
          {budget.id}
          {scope && <span className="ml-2 text-2xs text-mc-text-muted">{scope}</span>}
        </span>
        <span className="text-xs text-mc-text tabular-nums shrink-0">
          {formatNumber(spent)} / {formatNumber(limit)}
        </span>
      </div>
      <div className="mt-1.5 h-1 w-full rounded-full bg-mc-fill overflow-hidden">
        <div className="h-full rounded-full bg-mc-accent" style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
      </div>
      <p className="mt-1 text-2xs text-mc-text-muted">重置时间：{formatTime(budget.resetsAt)}</p>
    </div>
  )
}

/** 一个分区块的小标题 */
function SectionTitle({ icon: Icon, children, extra }: { icon: typeof Gauge; children: string; extra?: string }) {
  return (
    <div className="flex items-center gap-2 mb-1.5">
      <Icon size={13} strokeWidth={1.75} className="text-mc-text-muted shrink-0" />
      <h3 className="text-sm font-semibold text-mc-text">{children}</h3>
      {extra && <span className="text-2xs text-mc-text-muted tabular-nums">{extra}</span>}
    </div>
  )
}

/**
 * 分区块的空态。三种情况要分开说：
 *   error   —— 取数失败（说清是哪个数据源）
 *   loading —— 还在读
 *   都不是  —— 内核没给这条数据
 */
function EmptyBlock({ error, loading, children }: { error?: string | null; loading: boolean; children: string }) {
  if (error) return <div className="mc-card p-3 text-2xs text-mc-error leading-relaxed break-words">{error}</div>
  if (loading) return <div className="mc-card p-3 text-2xs text-mc-text-muted">正在读取…</div>
  return <div className="mc-card p-3 text-2xs text-mc-text-muted leading-relaxed">{children}</div>
}

export default function UsageTab() {
  const { stats, limits, loading, error, statsError, limitsError, sessionID, load } = useUsageStore()
  const [sessionInput, setSessionInput] = useState('')

  useEffect(() => {
    void load()
  }, [load])

  const tools = stats?.tools
  const toolUsage = (tools?.usage ?? [])
    .slice()
    .sort((a, b) => (b.calls ?? 0) - (a.calls ?? 0))
    .slice(0, 10)
  const models = stats?.models ?? []
  const go = limits?.go
  const budgets = limits?.budgets ?? []

  // 「内核没返回数据」与「真的是 0」要分开说
  const noStats = stats === null
  const statsEmpty =
    stats !== null && totalTokens(stats.tokens) === 0 && !stats.sessions && !stats.steps && !stats.prompts

  return (
    <div className="max-w-2xl space-y-6">
      {/* 顶部：标题 + 刷新 */}
      <div className="flex items-center justify-between">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-mc-text">用量与额度</h3>
          <p className="text-2xs text-mc-text-muted mt-0.5">
            数据来自内核 session.stats 与 usage.limits
            {sessionID ? ` · 当前范围：单会话 ${sessionID}` : ' · 当前范围：全局'}
          </p>
        </div>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={() => void load()} disabled={loading}>
          刷新
        </Button>
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 h-16">
          <Spinner size={14} tone="muted" />
          <span className="text-2xs text-mc-text-muted">正在读取用量数据…</span>
        </div>
      )}

      {/* 失败提示：store 的 error 与分区块的空态双通道 */}
      {error && !loading && (
        <div className="mc-card p-2.5 flex items-start gap-2">
          <StatusDot tone="error" className="mt-1" />
          <p className="text-2xs text-mc-error leading-relaxed break-words">{error}</p>
        </div>
      )}

      {/* 1. 用量总览 */}
      <section>
        <SectionTitle icon={Gauge}>用量总览</SectionTitle>
        {noStats ? (
          <EmptyBlock error={statsError ? `用量统计读取失败：${statsError}` : null} loading={loading}>
            内核没有返回用量统计。
          </EmptyBlock>
        ) : statsEmpty ? (
          <div className="mc-card p-3 text-2xs text-mc-text-muted leading-relaxed">
            内核返回了统计，但这个范围内用量全是 0 —— 还没有实际调用。
          </div>
        ) : (
          <div className="mc-group">
            <StatRow label="Token 合计" value={formatNumber(totalTokens(stats.tokens))} />
            <StatRow label="输入" value={formatNumber(stats.tokens?.input ?? 0)} />
            <StatRow label="输出" value={formatNumber(stats.tokens?.output ?? 0)} />
            <StatRow label="推理" value={formatNumber(stats.tokens?.reasoning ?? 0)} />
            <StatRow label="缓存读取" value={formatNumber(stats.tokens?.cache?.read ?? 0)} />
            <StatRow label="缓存写入" value={formatNumber(stats.tokens?.cache?.write ?? 0)} />
            <StatRow label="成本" value={formatCost(stats.cost)} />
            <StatRow label="会话 / 子代理" value={`${stats.sessions ?? 0} / ${stats.subagents ?? 0}`} />
            <StatRow label="提示 / 步数" value={`${stats.prompts ?? 0} / ${stats.steps ?? 0}`} />
          </div>
        )}

        {/* 会话范围切换：留空 = 全局 */}
        <div className="mt-2 flex items-center gap-2">
          <input
            value={sessionInput}
            onChange={(e) => setSessionInput(e.target.value)}
            placeholder="会话 ID（留空看全局）"
            spellCheck={false}
            disabled={loading}
            className="mc-field font-mono flex-1 min-w-0"
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => void load(false, sessionInput.trim() || null)}
          >
            按会话统计
          </Button>
          {sessionID && (
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => {
                setSessionInput('')
                void load(false, null)
              }}
            >
              回到全局
            </Button>
          )}
        </div>
      </section>

      {/* 2. 工具调用 */}
      <section>
        <SectionTitle icon={Activity}>工具调用</SectionTitle>
        {noStats ? (
          <EmptyBlock error={statsError ? `工具调用数据读取失败：${statsError}` : null} loading={loading}>
            内核没有返回工具调用数据。
          </EmptyBlock>
        ) : !tools || (tools.totals?.calls ?? 0) === 0 ? (
          <div className="mc-card p-3 text-2xs text-mc-text-muted">还没有工具调用记录。</div>
        ) : (
          <>
            <div className="mc-group mb-2">
              <StatRow label="调用总数" value={formatNumber(tools.totals?.calls ?? 0)} />
              <StatRow
                label="成功 / 失败 / 未完成"
                value={`${tools.totals?.succeeded ?? 0} / ${tools.totals?.failed ?? 0} / ${tools.totals?.unfinished ?? 0}`}
              />
              {tools.mode && <StatRow label="统计模式" value={tools.mode} />}
            </div>
            {toolUsage.length === 0 ? (
              <div className="mc-card p-3 text-2xs text-mc-text-muted">内核没有给出逐工具明细。</div>
            ) : (
              <div className="mc-group">
                {toolUsage.map((t) => {
                  const calls = t.calls ?? 0
                  const rate = calls > 0 ? ((t.succeeded ?? 0) / calls) * 100 : 0
                  return (
                    <div key={t.name} className="mc-group-row justify-between gap-3">
                      <span className="text-xs text-mc-text font-mono truncate min-w-0">{t.name}</span>
                      <span className="text-xs text-mc-text tabular-nums shrink-0">
                        {formatNumber(calls)} 次
                        <span className="ml-2 text-2xs text-mc-text-muted">成功率 {rate.toFixed(0)}%</span>
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </section>

      {/* 3. 按模型分布 */}
      <section>
        <SectionTitle icon={Activity} extra={`${models.length} 个模型`}>
          按模型分布
        </SectionTitle>
        {noStats ? (
          <EmptyBlock error={statsError ? `模型分布读取失败：${statsError}` : null} loading={loading}>
            内核没有返回模型分布数据。
          </EmptyBlock>
        ) : models.length === 0 ? (
          <div className="mc-card p-3 text-2xs text-mc-text-muted">还没有模型调用记录。</div>
        ) : (
          <div className="mc-group">
            {models.map((m, i) => (
              <div
                key={`${m.model?.providerID ?? 'p'}/${m.model?.id ?? i}`}
                className="mc-group-row justify-between gap-3"
              >
                <span className="min-w-0 truncate">
                  <span className="text-xs text-mc-text font-mono">{m.model?.id ?? '未知模型'}</span>
                  <span className="ml-2 text-2xs text-mc-text-muted">{m.model?.providerID ?? '未知来源'}</span>
                </span>
                <span className="text-xs text-mc-text tabular-nums shrink-0">
                  {m.steps ?? 0} 步 · {formatNumber(totalTokens(m.tokens))} tok · {formatCost(m.cost)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. 额度（Go） */}
      <section>
        <SectionTitle icon={Gauge}>额度</SectionTitle>
        {limits === null ? (
          <EmptyBlock error={limitsError ? `额度读取失败：${limitsError}` : null} loading={loading}>
            内核没有返回额度信息。
          </EmptyBlock>
        ) : !go || (!go.rolling && !go.weekly && !go.monthly) ? (
          <div className="mc-card p-3 text-2xs text-mc-text-muted">当前没有额度限制信息。</div>
        ) : (
          <div className="mc-group">
            {go.rolling && <MeterRow name="滚动窗口" meter={go.rolling} />}
            {go.weekly && <MeterRow name="周额度" meter={go.weekly} />}
            {go.monthly && <MeterRow name="月额度" meter={go.monthly} />}
          </div>
        )}
      </section>

      {/* 5. 预算 */}
      <section>
        <SectionTitle icon={Wallet} extra={`${budgets.length} 项`}>
          预算
        </SectionTitle>
        {limits === null ? (
          <EmptyBlock error={limitsError ? `预算读取失败：${limitsError}` : null} loading={loading}>
            内核没有返回预算信息。
          </EmptyBlock>
        ) : budgets.length === 0 ? (
          <div className="mc-card p-3 text-2xs text-mc-text-muted">没有配置预算。</div>
        ) : (
          <div className="mc-group">
            {budgets.map((b) => (
              <BudgetRow key={b.id} budget={b} />
            ))}
          </div>
        )}
      </section>

      {/* 兜底说明：额度口径不确定时给个提示 */}
      <p className="text-2xs text-mc-text-muted leading-relaxed flex items-start gap-1.5">
        <AlertTriangle size={12} strokeWidth={1.75} className="mt-0.5 shrink-0" />
        额度百分比的内核口径可能是 0–1 的比例或 0–100 的百分数，这里按「小于等于 1 视作比例」归一化显示。
      </p>
    </div>
  )
}
