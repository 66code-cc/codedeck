import React, { useEffect, useState } from 'react'
import {
  Shield,
  Zap,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  Play,
  Activity,
  Plus,
  Trash2,
  Edit3,
  Download,
  Upload,
  BarChart3,
  X,
  ArrowRightLeft,
} from 'lucide-react'
import { ipc } from '@/lib/ipc'
import type {
  AppUpdateInfo,
  ChannelProbeItem,
  ProviderConfig,
  ProxyAnalytics,
  ProxyBudgetConfig,
  ProxyRequestLog,
  ProxyRoutingRule,
  ProxyStatus,
} from '@codedeck/shared/types'

interface RouterPageProps {
  proxy: ProxyStatus | null
  providers?: ProviderConfig[]
  onRefreshProxy: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const RouterPage: React.FC<RouterPageProps> = ({
  proxy,
  providers = [],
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
  const [analytics, setAnalytics] = useState<ProxyAnalytics | null>(null)
  const [channels, setChannels] = useState<ChannelProbeItem[]>([])

  // Custom Routing Rule CRUD modal
  const [ruleModalOpen, setRuleModalOpen] = useState(false)
  const [editRuleId, setEditRuleId] = useState('')
  const [ruleName, setRuleName] = useState('')
  const [ruleIntent, setRuleIntent] = useState<ProxyRoutingRule['matchIntent']>('subagent')
  const [ruleSource, setRuleSource] = useState('claude-sonnet-*')
  const [ruleTargetModel, setRuleTargetModel] = useState('claude-sonnet-5-轻享')
  const [ruleTargetProvider, setRuleTargetProvider] = useState('66code-official')
  const [ruleSavings, setRuleSavings] = useState(70)

  // Full Config Bundle Export/Import Migration modal
  const [migModalOpen, setMigModalOpen] = useState(false)
  const [migTab, setMigTab] = useState<'export' | 'import'>('export')
  const [includeSecrets, setIncludeSecrets] = useState(true)
  const [passphrase, setPassphrase] = useState('')
  const [importJson, setImportJson] = useState('')

  // Auto-Update check
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)

  const loadAll = async () => {
    const [r, b, l, a, c] = await Promise.all([
      ipc.listRoutingRules(),
      ipc.getProxyBudget(),
      ipc.listProxyLogs(40),
      ipc.getProxyAnalytics(14),
      ipc.get66codeChannelStatus(),
    ])
    setRules(r)
    setBudget(b)
    setLogs(l)
    setAnalytics(a)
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
        ? '已开启全局 127.0.0.1 代理接管（已备份原配置，退出客户端自动恢复直连）'
        : '已关闭全局代理并无损还原直连配置',
      'success',
    )
  }

  const handleToggleRule = async (rule: ProxyRoutingRule) => {
    const updated = { ...rule, enabled: !rule.enabled }
    await ipc.saveRoutingRule(updated)
    setRules((prev) => prev.map((r) => (r.id === rule.id ? updated : r)))
  }

  const openNewRule = () => {
    setEditRuleId('')
    setRuleName('')
    setRuleIntent('subagent')
    setRuleSource('claude-sonnet-*')
    setRuleTargetModel('claude-sonnet-5-轻享')
    setRuleTargetProvider(providers[0]?.id || '66code-official')
    setRuleSavings(70)
    setRuleModalOpen(true)
  }

  const openEditRule = (r: ProxyRoutingRule) => {
    setEditRuleId(r.id)
    setRuleName(r.name)
    setRuleIntent(r.matchIntent)
    setRuleSource(r.sourcePattern)
    setRuleTargetModel(r.targetModel)
    setRuleTargetProvider(r.targetProviderId || '66code-official')
    setRuleSavings(r.estimatedSavingsPct)
    setRuleModalOpen(true)
  }

  const handleSaveRule = async () => {
    if (!ruleName.trim() || !ruleSource.trim() || !ruleTargetModel.trim()) {
      onToast('请填写规则名称、源模型通配符与目标模型', 'error')
      return
    }
    const next: ProxyRoutingRule = {
      id: editRuleId || `rule-${Date.now()}`,
      name: ruleName.trim(),
      enabled: true,
      matchIntent: ruleIntent,
      sourcePattern: ruleSource.trim(),
      targetModel: ruleTargetModel.trim(),
      targetProviderId: ruleTargetProvider,
      estimatedSavingsPct: Number(ruleSavings) || 0,
    }
    await ipc.saveRoutingRule(next)
    setRuleModalOpen(false)
    await loadAll()
    onToast('路由规则已保存并实时生效', 'success')
  }

  const handleDeleteRule = async (id: string) => {
    await ipc.deleteRoutingRule(id)
    setRules((prev) => prev.filter((r) => r.id !== id))
    onToast('已删除路由规则', 'info')
  }

  const handleApplyPreset = async (mode: 'save' | 'full') => {
    for (const r of rules) {
      const enabled = mode === 'save' ? true : r.matchIntent === 'model-alias'
      await ipc.saveRoutingRule({ ...r, enabled })
    }
    await loadAll()
    onToast(mode === 'save' ? '已切换「智能省钱模式」' : '已切换「满血直通模式」（仅保留防 503 修正）', 'success')
  }

  const handleSaveBudget = async () => {
    await ipc.updateProxyBudget(budget)
    onToast('预算熔断阈值已保存并立即生效', 'success')
  }

  const handleExportBundle = async () => {
    try {
      const res = await ipc.exportConfigBundle(includeSecrets, passphrase || undefined)
      const blob = new Blob([res.bundleJson], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `codedeck-backup-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      onToast(
        `已导出整包配置（${res.providersCount} 供应商 / ${res.mcpServersCount} MCP / ${res.assetsCount} 资产，${res.encryptedSecrets ? '密钥已 AES-256-GCM 加密' : '不含密钥'}）`,
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleImportBundle = async () => {
    if (!importJson.trim()) {
      onToast('请粘贴或选择备份 JSON 内容', 'error')
      return
    }
    try {
      const sum = await ipc.importConfigBundle(importJson, passphrase || undefined)
      setMigModalOpen(false)
      setImportJson('')
      setPassphrase('')
      await loadAll()
      onToast(
        `导入完成：${sum.providersImported} 供应商（还原 ${sum.secretsRestored} 密钥）、${sum.routingRulesImported} 路由、${sum.mcpServersImported} MCP、${sum.assetsImported} 资产`,
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const info = await ipc.checkAppUpdate()
      setUpdateInfo(info)
      onToast(
        info.hasUpdate
          ? `发现新版 v${info.latestVersion}，点击即可一键下载更新`
          : `当前 v${info.currentVersion} 已是最新版本`,
        info.hasUpdate ? 'info' : 'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const maxDailyCost = Math.max(...(analytics?.daily.map((d) => d.costYuan) || [0.1]), 0.1)

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1220px] mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">
              本地智能路由、跨协议桥接与真实 Token 账单
            </h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              本机回环 <code className="font-mono">{proxy?.baseUrl || 'http://127.0.0.1:16660'}</code>（零翻墙），支持 Anthropic ↔ OpenAI 流式跨协议翻译、实时 SSE 计量与整包迁移。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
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
            <button onClick={() => setMigModalOpen(true)} className="btn-secondary">
              <Download size={14} />
              <span>整包迁移</span>
            </button>
            <button onClick={handleCheckUpdate} disabled={checkingUpdate} className="btn-secondary">
              <RefreshCw size={14} className={checkingUpdate ? 'animate-spin' : ''} />
              <span>{checkingUpdate ? '检查中' : '检查更新'}</span>
            </button>
            <button onClick={handleToggleGlobal} className={proxy?.globalTakeoverEnabled ? 'btn-primary' : 'btn-secondary'}>
              <Shield size={14} />
              <span>{proxy?.globalTakeoverEnabled ? '关闭全局接管（还原直连）' : '开启全局代理接管'}</span>
            </button>
          </div>
        </div>

        {updateInfo?.hasUpdate && (
          <div
            className="p-3.5 rounded-[10px] flex items-center justify-between gap-3"
            style={{ background: 'var(--brand-soft)', border: '1px solid var(--brand)' }}
          >
            <span className="text-[13px] text-fg">
              发现新版本 <code className="font-mono font-semibold">v{updateInfo.latestVersion}</code>（当前 v{updateInfo.currentVersion}）
            </span>
            <button
              onClick={async () => {
                if (updateInfo.assetUrl && updateInfo.assetName) {
                  await ipc.downloadInstallUpdate(updateInfo.assetUrl, updateInfo.assetName)
                  onToast('新版安装包已下载并自动启动', 'success')
                } else {
                  await ipc.openExternal(updateInfo.releaseUrl)
                }
              }}
              className="btn-primary !h-8"
            >
              立即下载更新
            </button>
          </div>
        )}

        {/* KPI Row (Real Token + Cost Metrics) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[
            {
              label: '14 日真实总 Token',
              value: `${(((analytics?.totalInputTokens || 0) + (analytics?.totalOutputTokens || 0)) / 1000).toFixed(1)}K`,
              sub: `缓存命中 ${((analytics?.totalCacheReadTokens || 0) / 1000).toFixed(1)}K`,
              accent: 'var(--text-primary)',
            },
            {
              label: '14 日累计消耗',
              value: `¥${(analytics?.totalCostYuan || 0).toFixed(2)}`,
              sub: `今日 ¥${(proxy?.todaySpendYuan || 0).toFixed(3)} / 上限 ¥${budget.dailyHardLimitYuan.toFixed(0)}`,
              accent: 'var(--text-primary)',
            },
            {
              label: '智能轻享路由已省',
              value: `¥${(proxy?.todaySavedYuan || 0).toFixed(2)}`,
              sub: '支持 Anthropic ↔ OpenAI 自动桥接',
              accent: 'var(--accent-text)',
            },
            {
              label: '本地代理状态',
              value: proxy?.running ? `:${proxy.port}` : '未启动',
              sub: `${proxy?.todayRequests || 0} 次请求 · ${proxy?.activeSessions || 0} 隔离终端`,
              accent: 'var(--success-text)',
            },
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

        {/* Local Real Token Consumption Charts (Daily + Model Breakdown) */}
        {analytics && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <BarChart3 size={15} style={{ color: 'var(--brand)' }} />
                  近 14 日真实本地 Token 消耗趋势
                </h2>
                <span className="font-mono num text-[11.5px] text-fg-tertiary">
                  共 {analytics.totalRequests} 次请求（SSE 实采）
                </span>
              </div>
              <div className="h-[132px] flex items-end gap-2 pt-3">
                {analytics.daily.map((d) => {
                  const pct = Math.max(8, Math.round((d.costYuan / maxDailyCost) * 100))
                  return (
                    <div key={d.day} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                      <span className="font-mono num text-[11px] text-fg-tertiary">
                        ¥{d.costYuan.toFixed(2)}
                      </span>
                      <div className="w-full h-[84px] flex items-end justify-center">
                        <div
                          className="w-full max-w-[34px] rounded-t-[6px] transition-all"
                          style={{ height: `${pct}%`, background: 'var(--brand)' }}
                          title={`${d.day}: ${d.requests} req, ${(d.inputTokens / 1000).toFixed(1)}K in / ${(d.outputTokens / 1000).toFixed(1)}K out`}
                        />
                      </div>
                      <span className="font-mono num text-[11px] text-fg-tertiary truncate">
                        {d.day.slice(-5)}
                      </span>
                    </div>
                  )
                })}
                {analytics.daily.length === 0 && (
                  <div className="w-full h-full flex items-center justify-center text-[12.5px] text-fg-tertiary">
                    启动终端发起请求后，此处将展示每日真实 Token 与费用柱图
                  </div>
                )}
              </div>
            </div>

            <div className="surface-card p-4 flex flex-col gap-2.5">
              <h2 className="text-[14px] font-semibold text-fg">按模型与工具消耗分布</h2>
              <div className="flex flex-col gap-2 overflow-y-auto max-h-[144px]">
                {analytics.byModel.map((m) => (
                  <div key={m.model} className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-mono text-fg truncate">{m.model}</span>
                    <span className="font-mono num text-fg-secondary shrink-0">
                      {((m.inputTokens + m.outputTokens) / 1000).toFixed(1)}K · ¥{m.costYuan.toFixed(2)}
                    </span>
                  </div>
                ))}
                {analytics.byModel.length === 0 && (
                  <div className="text-[12px] text-fg-tertiary py-6 text-center">暂无模型消耗数据</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Smart Tier-Saving & Cross-Protocol Rules CRUD + Budget */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap size={15} style={{ color: 'var(--brand)' }} />
                <h2 className="text-[14px] font-semibold text-fg">自定义路由与跨协议分流规则</h2>
              </div>
              <div className="flex items-center gap-1.5">
                <button onClick={() => void handleApplyPreset('save')} className="btn-secondary !h-7 !px-2.5 text-[11.5px]">
                  一键省钱预设
                </button>
                <button onClick={() => void handleApplyPreset('full')} className="btn-secondary !h-7 !px-2.5 text-[11.5px]">
                  满血直通
                </button>
                <button onClick={openNewRule} className="btn-primary !h-7 !px-2.5 text-[11.5px]">
                  <Plus size={12} />
                  <span>新建规则</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              {rules.map((r) => (
                <div
                  key={r.id}
                  className="p-3 rounded-[9px] flex items-center justify-between gap-3"
                  style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg truncate">{r.name}</div>
                    <div className="font-mono text-[11.5px] text-fg-tertiary mt-0.5 truncate">
                      [{r.matchIntent}] {r.sourcePattern} →{' '}
                      <span style={{ color: 'var(--accent-text)' }}>{r.targetModel}</span>
                      <span className="ml-2 opacity-75">@ {r.targetProviderId}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {r.estimatedSavingsPct > 0 && (
                      <span
                        className="badge-pill num font-mono"
                        style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                      >
                        省 ~{r.estimatedSavingsPct}%
                      </span>
                    )}
                    <button onClick={() => openEditRule(r)} className="btn-ghost !h-7 !w-7 !p-0" title="编辑规则">
                      <Edit3 size={12} />
                    </button>
                    <button onClick={() => void handleDeleteRule(r.id)} className="btn-ghost !h-7 !w-7 !p-0" title="删除规则">
                      <Trash2 size={12} />
                    </button>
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
              66code 实时通道健康（红灯自动触发 Failover）
            </h2>
            <button onClick={() => { void loadAll(); void onRefreshProxy() }} className="btn-ghost !h-7 text-[12px]">
              <RefreshCw size={12} />
              <span>刷新</span>
            </button>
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

        {/* Real-time Sanitized Request Stream (with real tokens & protocol bridge badge) */}
        <div className="surface-card overflow-hidden">
          <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
            <span className="text-[13.5px] font-semibold text-fg">本地代理实时请求流水（真实 Token 计量，不存对话正文）</span>
            <span className="num text-[12px] text-fg-tertiary">最近 {logs.length} 条</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12.5px]">
              <thead>
                <tr style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}>
                  <th className="py-2.5 px-4 font-medium">Agent</th>
                  <th className="py-2.5 px-3 font-medium">请求模型 → 实际路由</th>
                  <th className="py-2.5 px-3 font-medium">协议/规则</th>
                  <th className="py-2.5 px-3 font-medium">状态</th>
                  <th className="py-2.5 px-3 font-medium text-right">输入/输出 Token</th>
                  <th className="py-2.5 px-4 font-medium text-right">实计费用</th>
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
                    <td className="py-2.5 px-3 font-mono text-[11.5px]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-fg-tertiary">{l.routeReason}</span>
                        {l.translatedProtocol && (
                          <span
                            className="badge-pill"
                            style={{ background: 'var(--brand-soft)', color: 'var(--accent-text)' }}
                          >
                            <ArrowRightLeft size={10} />
                            {l.translatedProtocol}
                          </span>
                        )}
                      </div>
                    </td>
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
                    <td className="py-2.5 px-3 text-right font-mono num text-fg-secondary">
                      {l.inputTokens.toLocaleString()} / {l.outputTokens.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono num text-fg">¥{l.estimatedCostYuan.toFixed(4)}</td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-fg-tertiary">
                      暂无请求记录，在工作台启动 Agent 终端即可在此实时观察跨协议转换与真实 Token 账单。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Add / Edit Routing Rule Modal */}
      {ruleModalOpen && (
        <div className="modal-backdrop" onClick={() => setRuleModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[520px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[15px] font-semibold text-fg">
                {editRuleId ? '编辑路由规则' : '新建自定义路由规则'}
              </h3>
              <button onClick={() => setRuleModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">规则名称</label>
                <input value={ruleName} onChange={(e) => setRuleName(e.target.value)} className="input-field" placeholder="如：子任务自动切 DeepSeek" />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">触发场景</label>
                  <select
                    value={ruleIntent}
                    onChange={(e) => setRuleIntent(e.target.value as ProxyRoutingRule['matchIntent'])}
                    className="input-field"
                  >
                    <option value="subagent">子代理/代码检索 (subagent)</option>
                    <option value="compact">上下文自动压缩 (compact)</option>
                    <option value="fast">轻量快答 (fast)</option>
                    <option value="model-alias">固定模型映射 (model-alias)</option>
                    <option value="default">全部默认请求 (default)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">源模型匹配（支持 * 通配）</label>
                  <input value={ruleSource} onChange={(e) => setRuleSource(e.target.value)} className="input-field font-mono" placeholder="claude-sonnet-*" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">目标模型名</label>
                  <input value={ruleTargetModel} onChange={(e) => setRuleTargetModel(e.target.value)} className="input-field font-mono" placeholder="claude-sonnet-5-轻享" />
                </div>
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">目标供应商（跨协议自动桥接）</label>
                  <select
                    value={ruleTargetProvider}
                    onChange={(e) => setRuleTargetProvider(e.target.value)}
                    className="input-field"
                  >
                    {providers.length === 0 && <option value="66code-official">66code (主力直连)</option>}
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.apiFormat || 'auto'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">预估节省比例 (%)</label>
                <input
                  type="number"
                  min={0}
                  max={99}
                  value={ruleSavings}
                  onChange={(e) => setRuleSavings(Number(e.target.value))}
                  className="input-field font-mono num"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setRuleModalOpen(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleSaveRule} className="btn-primary">
                保存规则
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Config Bundle Export/Import Migration Modal */}
      {migModalOpen && (
        <div className="modal-backdrop" onClick={() => setMigModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[540px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">整包配置导入 / 导出迁移（换机 1 分钟还原）</h3>
              <button onClick={() => setMigModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex gap-1.5 mb-4">
              <button
                onClick={() => setMigTab('export')}
                className={migTab === 'export' ? 'btn-primary !h-8' : 'btn-secondary !h-8'}
              >
                <Download size={13} />
                <span>导出整包备份</span>
              </button>
              <button
                onClick={() => setMigTab('import')}
                className={migTab === 'import' ? 'btn-primary !h-8' : 'btn-secondary !h-8'}
              >
                <Upload size={13} />
                <span>从备份文件恢复</span>
              </button>
            </div>

            {migTab === 'export' ? (
              <div className="flex flex-col gap-3">
                <p className="text-[12.5px] text-fg-secondary m-0">
                  打包全部供应商配置、自定义路由规则、预算阈值、MCP 服务器、已安装 Skills/Roles/Rules 及工作区书签。
                </p>
                <label className="flex items-center gap-2 text-[12.5px] text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeSecrets}
                    onChange={(e) => setIncludeSecrets(e.target.checked)}
                  />
                  <span>同时打包 API Key（使用 AES-256-GCM + 口令强加密，绝不落明文）</span>
                </label>
                {includeSecrets && (
                  <div>
                    <label className="block text-[12px] text-fg-secondary mb-1">设置加密口令（至少 4 位，恢复时必填）</label>
                    <input
                      type="password"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="输入迁移口令..."
                      className="input-field"
                    />
                  </div>
                )}
                <div className="flex justify-end gap-2 mt-2">
                  <button onClick={() => setMigModalOpen(false)} className="btn-secondary">
                    取消
                  </button>
                  <button onClick={handleExportBundle} className="btn-primary">
                    <Download size={13} />
                    <span>下载整包 JSON</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <input
                  type="file"
                  accept=".json"
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (f) setImportJson(await f.text())
                  }}
                  className="text-[12px] text-fg-secondary"
                />
                <textarea
                  rows={6}
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                  placeholder="选择备份文件或直接粘贴 codedeck-backup-*.json 内容..."
                  className="w-full p-2.5 rounded-[8px] font-mono text-[11.5px] outline-none"
                  style={{ background: 'var(--bg-3)', border: '1px solid var(--border-default)' }}
                />
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">解密口令（若备份含加密密钥则填写）</label>
                  <input
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="选填"
                    className="input-field"
                  />
                </div>
                <div className="flex justify-end gap-2 mt-2">
                  <button onClick={() => setMigModalOpen(false)} className="btn-secondary">
                    取消
                  </button>
                  <button onClick={handleImportBundle} className="btn-primary">
                    <Upload size={13} />
                    <span>一键导入并同步</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
