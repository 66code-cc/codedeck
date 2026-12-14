import React, { useEffect, useState } from 'react'
import {
  Shield,
  Zap,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  Play,
  Activity,
} from 'lucide-react'
import { ipc } from '@/lib/ipc'
import type {
  ChannelProbeItem,
  ProxyBudgetConfig,
  ProxyRequestLog,
  ProxyRoutingRule,
  ProxyStatus,
} from '@codedeck/shared/types'

interface RouterPageProps {
  proxy: ProxyStatus | null
  onRefreshProxy: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const RouterPage: React.FC<RouterPageProps> = ({
  proxy,
  onRefreshProxy,
  onToast,
}) => {
  const [rules, setRules] = useState<ProxyRoutingRule[]>([])
  const [budget, setBudget] = useState<ProxyBudgetConfig>({
    dailyWarnYuan: 20,
    dailyHardLimitYuan: 50,
    sessionHardLimitYuan: 15,
    hardStopAction: 'pause-confirm',
    liteFallbackModel: 'claude-sonnet-5-轻享',
  })
  const [logs, setLogs] = useState<ProxyRequestLog[]>([])
  const [channels, setChannels] = useState<ChannelProbeItem[]>([])

  const loadAll = async () => {
    const [r, b, l, c] = await Promise.all([
      ipc.listRoutingRules(),
      ipc.getProxyBudget(),
      ipc.listProxyLogs(40),
      ipc.get66codeChannelStatus(),
    ])
    setRules(r)
    setBudget(b)
    setLogs(l)
    setChannels(c)
  }

  useEffect(() => {
    void loadAll()
  }, [])

  const handleToggleGlobal = async () => {
    const next = !proxy?.globalTakeoverEnabled
    await ipc.toggleGlobalProxy(next, ['claude-code', 'codex', 'gemini-cli', 'opencode'])
    await onRefreshProxy()
    onToast(
      next
        ? '已开启全局 127.0.0.1 代理接管（已备份原配置，退出客户端自动恢复 Direct 直连）'
        : '已关闭全局代理并无损还原 Direct 直连配置',
      'success',
    )
  }

  const handleToggleRule = async (rule: ProxyRoutingRule) => {
    const updated = { ...rule, enabled: !rule.enabled }
    await ipc.saveRoutingRule(updated)
    setRules((prev) => prev.map((r) => (r.id === rule.id ? updated : r)))
  }

  const handleSaveBudget = async () => {
    await ipc.updateProxyBudget(budget)
    onToast('预算熔断阈值已保存并立即生效', 'success')
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1220px] mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">
              双轨本地代理与智能省钱路由
            </h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              纯本机回环 <code className="font-mono">{proxy?.baseUrl || 'http://127.0.0.1:16660'}</code>（零翻墙/零隧道），内置终端默认独立接管，自动省钱分流与 404/503 兜底。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {proxy?.budgetPaused && (
              <button
                onClick={async () => {
                  await ipc.resumeProxyBudget()
                  await onRefreshProxy()
                  onToast('已手动解除预算熔断暂停', 'success')
                }}
                className="btn-primary"
                style={{ background: 'var(--warning)' }}
              >
                <Play size={14} />
                <span>解除预算暂停</span>
              </button>
            )}
            <button onClick={handleToggleGlobal} className={proxy?.globalTakeoverEnabled ? 'btn-primary' : 'btn-secondary'}>
              <Shield size={14} />
              <span>{proxy?.globalTakeoverEnabled ? '关闭全局接管（还原直连）' : '开启全局代理接管'}</span>
            </button>
            <button onClick={() => { void loadAll(); void onRefreshProxy() }} className="btn-secondary">
              <RefreshCw size={14} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {/* KPI Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[
            { label: '代理运行状态', value: proxy?.running ? `127.0.0.1:${proxy.port}` : '未启动', sub: proxy?.globalTakeoverEnabled ? '内置终端 + 全局接管' : '内置终端隔离 + 全局 Direct', accent: 'var(--success-text)' },
            { label: '今日估算消耗', value: `¥${(proxy?.todaySpendYuan || 0).toFixed(3)}`, sub: `限额 ¥${budget.dailyHardLimitYuan.toFixed(0)} / 日`, accent: 'var(--text-primary)' },
            { label: '智能轻享路由已省', value: `¥${(proxy?.todaySavedYuan || 0).toFixed(2)}`, sub: '主力任务与子任务自动分流', accent: 'var(--accent-text)' },
            { label: '今日代理请求', value: `${proxy?.todayRequests || 0}`, sub: `活跃隔离会话 ${proxy?.activeSessions || 0}`, accent: 'var(--text-primary)' },
          ].map((kpi) => (
            <div key={kpi.label} className="surface-card p-4">
              <div className="text-[12px] text-fg-tertiary mb-1.5">{kpi.label}</div>
              <div className="num font-mono text-[20px] font-semibold" style={{ color: kpi.accent }}>
                {kpi.value}
              </div>
              <div className="text-[11.5px] text-fg-tertiary mt-1">{kpi.sub}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Smart Tier-Saving Rules */}
          <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap size={15} style={{ color: 'var(--brand)' }} />
                <h2 className="text-[14px] font-semibold text-fg">意图分级省钱路由（66code 轻享分流）</h2>
              </div>
              <span className="text-[11.5px] text-fg-tertiary">自动包含 count_tokens 404 本地估算兜底</span>
            </div>

            <div className="flex flex-col gap-2">
              {rules.map((r) => (
                <div
                  key={r.id}
                  className="p-3 rounded-[9px] flex items-center justify-between gap-3"
                  style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg">{r.name}</div>
                    <div className="font-mono text-[11.5px] text-fg-tertiary mt-0.5">
                      [{r.matchIntent}] {r.sourcePattern} → <span style={{ color: 'var(--accent-text)' }}>{r.targetModel}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {r.estimatedSavingsPct > 0 && (
                      <span
                        className="badge-pill num font-mono"
                        style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                      >
                        省 ~{r.estimatedSavingsPct}%
                      </span>
                    )}
                    <input
                      type="checkbox"
                      checked={r.enabled}
                      onChange={() => void handleToggleRule(r)}
                      className="cursor-pointer"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Budget Circuit Breaker */}
          <div className="surface-card p-4 flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle size={15} style={{ color: 'var(--warning-text)' }} />
              <h2 className="text-[14px] font-semibold text-fg">预算熔断保护</h2>
            </div>

            <div className="flex flex-col gap-2.5">
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">单日预警阈值 (¥)</label>
                <input
                  type="number"
                  value={budget.dailyWarnYuan}
                  onChange={(e) => setBudget({ ...budget, dailyWarnYuan: Number(e.target.value) })}
                  className="input-field font-mono num"
                />
              </div>
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">单日硬熔断上限 (¥)</label>
                <input
                  type="number"
                  value={budget.dailyHardLimitYuan}
                  onChange={(e) => setBudget({ ...budget, dailyHardLimitYuan: Number(e.target.value) })}
                  className="input-field font-mono num"
                />
              </div>
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">单会话硬上限 (¥)</label>
                <input
                  type="number"
                  value={budget.sessionHardLimitYuan}
                  onChange={(e) => setBudget({ ...budget, sessionHardLimitYuan: Number(e.target.value) })}
                  className="input-field font-mono num"
                />
              </div>
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">触发上限时动作</label>
                <select
                  value={budget.hardStopAction}
                  onChange={(e) =>
                    setBudget({ ...budget, hardStopAction: e.target.value as ProxyBudgetConfig['hardStopAction'] })
                  }
                  className="input-field"
                >
                  <option value="pause-confirm">暂停新请求并提示确认</option>
                  <option value="downgrade-lite">自动降级至轻享模型继续</option>
                  <option value="warn-only">仅记录警告不阻断</option>
                </select>
              </div>
              <button onClick={handleSaveBudget} className="btn-primary mt-1">
                保存熔断设置
              </button>
            </div>
          </div>
        </div>

        {/* Live 66code Channel Health Strip */}
        <div className="surface-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
              <Activity size={15} style={{ color: 'var(--probe-ok)' }} />
              66code 实时通道探活（红灯自动触发 Failover 避障）
            </h2>
            <span className="text-[11.5px] text-fg-tertiary">数据源：/api/v1/model-plaza/channel-status</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {channels.slice(0, 5).map((ch) => {
              const color =
                ch.primary_status === 'operational'
                  ? 'var(--probe-ok)'
                  : ch.primary_status === 'degraded'
                    ? 'var(--probe-warn)'
                    : 'var(--probe-err)'
              return (
                <div
                  key={ch.group_name}
                  className="p-3 rounded-[9px]"
                  style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[12.5px] font-medium text-fg truncate">{ch.group_name}</span>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
                  </div>
                  <div className="font-mono text-[11px] text-fg-tertiary truncate mb-1.5">
                    {ch.primary_model}
                  </div>
                  <div className="flex items-center justify-between font-mono num text-[11px] text-fg-secondary">
                    <span>{ch.primary_latency_ms ? `${ch.primary_latency_ms}ms` : '—'}</span>
                    <span>{ch.availability_7d != null ? `${ch.availability_7d.toFixed(1)}%` : '—'}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Real-time Sanitized Request Stream */}
        <div className="surface-card overflow-hidden">
          <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
            <span className="text-[13.5px] font-semibold text-fg">本地代理实时请求流水（仅记录脱敏元数据，不存正文）</span>
            <span className="num text-[12px] text-fg-tertiary">最近 {logs.length} 条</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12.5px]">
              <thead>
                <tr style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}>
                  <th className="py-2.5 px-4 font-medium">Agent</th>
                  <th className="py-2.5 px-3 font-medium">请求模型 → 实际路由</th>
                  <th className="py-2.5 px-3 font-medium">规则</th>
                  <th className="py-2.5 px-3 font-medium">状态</th>
                  <th className="py-2.5 px-3 font-medium text-right">TTFT</th>
                  <th className="py-2.5 px-4 font-medium text-right">估算费用</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                    <td className="py-2.5 px-4 font-mono text-fg">{l.agentId}</td>
                    <td className="py-2.5 px-3 font-mono">
                      <span className="text-fg-secondary">{l.requestedModel || '—'}</span>
                      {l.routedModel && l.routedModel !== l.requestedModel && (
                        <span style={{ color: 'var(--accent-text)' }}> → {l.routedModel}</span>
                      )}
                      {l.errorHint && (
                        <div className="text-[11px] mt-0.5" style={{ color: 'var(--danger-text)' }}>
                          {l.errorHint}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-fg-tertiary font-mono text-[11.5px]">{l.routeReason}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className="badge-pill num font-mono"
                        style={{
                          background: l.statusCode < 400 ? 'var(--success-soft)' : 'var(--danger-soft)',
                          color: l.statusCode < 400 ? 'var(--success-text)' : 'var(--danger-text)',
                        }}
                      >
                        {l.statusCode < 400 && <CheckCircle2 size={10} />}
                        {l.statusCode}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono num text-fg-secondary">{l.ttftMs}ms</td>
                    <td className="py-2.5 px-4 text-right font-mono num text-fg">¥{l.estimatedCostYuan.toFixed(4)}</td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-fg-tertiary">
                      暂无请求记录，在工作台启动 Agent 终端即可在此实时观察路由与省钱明细。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}
