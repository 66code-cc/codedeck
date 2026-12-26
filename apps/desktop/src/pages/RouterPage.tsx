import React, { useEffect, useState } from 'react'
import {
  Shield,
  Zap,
  RefreshCw,
  Play,
  Plus,
  Trash2,
  Pencil,
  Download,
  Upload,
  Lock,
  X,
  BarChart3,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react'
import { ipc, type ChannelHealthSummary } from '@/lib/ipc'
import type {
  AppUpdateInfo,
  ProviderConfig,
  ProxyAnalytics,
  ProxyBudgetConfig,
  ProxyRequestLog,
  ProxyRoutingRule,
  ProxyStatus,
} from '@codedeck/shared/types'

interface RouterPageProps {
  proxy: ProxyStatus | null
  providers: ProviderConfig[]
  onRefreshProxy: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const RouterPage: React.FC<RouterPageProps> = ({
  proxy,
  providers,
  onRefreshProxy,
  onToast,
}) => {
  const [section, setSection] = useState<'routing' | 'advanced'>('routing')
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
  const [health, setHealth] = useState<ChannelHealthSummary | null>(null)

  // Rule CRUD Modal
  const [ruleModalOpen, setRuleModalOpen] = useState(false)
  const [editRuleId, setEditRuleId] = useState('')
  const [ruleName, setRuleName] = useState('')
  const [ruleIntent, setRuleIntent] = useState<ProxyRoutingRule['matchIntent']>('subagent')
  const [ruleSource, setRuleSource] = useState('claude-sonnet-*')
  const [ruleTargetModel, setRuleTargetModel] = useState('claude-sonnet-5-轻享')
  const [ruleTargetProvider, setRuleTargetProvider] = useState('66code-official')
  const [ruleSavings, setRuleSavings] = useState(70)

  // Encrypted Bundle Migration Modal
  const [migModalOpen, setMigModalOpen] = useState(false)
  const [includeSecrets, setIncludeSecrets] = useState(true)
  const [passphrase, setPassphrase] = useState('')
  const [importJson, setImportJson] = useState('')
  const [importPass, setImportPass] = useState('')

  // Auto-update & Global Takeover lock
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [togglingGlobal, setTogglingGlobal] = useState(false)

  const loadAll = async () => {
    const [r, b, l, an, h] = await Promise.all([
      ipc.listRoutingRules(),
      ipc.getProxyBudget(),
      ipc.listProxyLogs(40),
      ipc.getProxyAnalytics(14),
      ipc.get66codeChannelStatus(),
      onRefreshProxy(),
    ])
    setRules(r)
    setBudget(b)
    setLogs(l)
    setAnalytics(an)
    setHealth(h)
  }

  useEffect(() => {
    void loadAll()
  }, [])

  const handleToggleGlobal = async () => {
    if (togglingGlobal) return
    setTogglingGlobal(true)
    const next = !proxy?.globalTakeoverEnabled
    try {
      const updated = await ipc.toggleGlobalProxy(next, ['claude-code', 'codex', 'gemini-cli', 'opencode'])
      await onRefreshProxy()
      if (next && updated?.takeoverWarnings && updated.takeoverWarnings.length > 0) {
        onToast(
          `部分工具已开启接管；以下工具跳过或失败：${updated.takeoverWarnings.join('；')}`,
          'info',
        )
      } else {
        onToast(next ? '已开启全局智能路由（退出客户端自动还原）' : '已切换回直连模式', 'success')
      }
    } catch (err) {
      await onRefreshProxy()
      onToast(String(err), 'error')
    } finally {
      setTogglingGlobal(false)
    }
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
      onToast('请填写规则名称、源模型与目标模型', 'error')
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
    onToast('路由规则已生效', 'success')
  }

  const handleDeleteRule = async (id: string) => {
    await ipc.deleteRoutingRule(id)
    setRules((prev) => prev.filter((r) => r.id !== id))
    onToast('已删除规则', 'info')
  }

  const handleApplyPreset = async (mode: 'save' | 'full') => {
    for (const r of rules) {
      const enabled = mode === 'save' ? true : r.matchIntent === 'model-alias'
      await ipc.saveRoutingRule({ ...r, enabled })
    }
    await loadAll()
    onToast(mode === 'save' ? '已启用智能省钱模式' : '已切换为原模型直通模式', 'success')
  }

  const handleSaveBudget = async () => {
    await ipc.updateProxyBudget(budget)
    onToast('预算上限已更新', 'success')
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
      onToast(`已导出迁移包（${res.providersCount} 密钥源 · ${res.routingRulesCount} 规则）`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleImportBundle = async () => {
    if (!importJson.trim()) {
      onToast('请先粘贴或选择迁移包文件', 'error')
      return
    }
    try {
      const summary = await ipc.importConfigBundle(importJson, importPass || undefined)
      setMigModalOpen(false)
      setImportJson('')
      setImportPass('')
      await loadAll()
      await onRefreshProxy()
      onToast(`导入完成：恢复 ${summary.providersImported} 个供应商、${summary.routingRulesImported} 条规则`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const info = await ipc.checkAppUpdate()
      setUpdateInfo(info)
      onToast(info.hasUpdate ? `发现新版本 v${info.latestVersion}` : `当前已是最新版 v${info.currentVersion}`, 'info')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const maxDailyCost = Math.max(...(analytics?.daily.map((d) => d.costYuan) || [0.1]), 0.1)

  const statusTone =
    health?.overall === 'offline'
      ? { bg: 'var(--danger-soft)', fg: 'var(--danger-text)', dot: 'var(--probe-err)', label: '服务暂不可达' }
      : health?.overall === 'degraded'
        ? { bg: 'var(--warning-soft)', fg: 'var(--warning-text)', dot: 'var(--probe-warn)', label: '网络略有波动' }
        : { bg: 'var(--success-soft)', fg: 'var(--success-text)', dot: 'var(--probe-ok)', label: '服务畅通' }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1140px] mx-auto flex flex-col gap-5">
        {/* Clean Header with Sanitized Connectivity Status (ZERO internal channel leakage!) */}
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">用量与智能路由</h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              追踪真实花费、按需开启省钱分流与每日预算保护。
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {proxy?.budgetPaused && (
              <button
                onClick={async () => {
                  try {
                    await ipc.resumeProxyBudget(20)
                    await onRefreshProxy()
                    onToast('已为今日临时加额 +¥20（长期日限额不变，明日自动恢复）', 'success')
                  } catch (err) {
                    onToast(String(err), 'error')
                  }
                }}
                className="btn-primary !h-8"
                style={{ background: 'var(--warning)' }}
              >
                <Play size={13} />
                <span>今日临时加额 (+¥20)</span>
              </button>
            )}
            <button
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-2 h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-opacity hover:opacity-85"
              style={{ background: statusTone.bg, color: statusTone.fg }}
              title="点击重新检测服务连通性"
            >
              <span className="w-2 h-2 rounded-full" style={{ background: statusTone.dot }} />
              <span>{statusTone.label}</span>
              {health && health.latencyMs > 0 && health.overall !== 'offline' && (
                <span className="font-mono num opacity-80">{health.latencyMs}ms</span>
              )}
            </button>
          </div>
        </div>

        {/* P1-5: Per-Session Budget Circuit Breaker Resume Banner */}
        {proxy?.pausedSessions && proxy.pausedSessions.length > 0 && (
          <div
            className="surface-card p-3.5 flex flex-col gap-2"
            style={{ background: 'var(--warning-soft)', borderColor: 'var(--warning)' }}
          >
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--warning-text)' }}>
              以下终端会话已触发单会话预算上限（其它会话不受影响）：
            </div>
            <div className="flex flex-wrap gap-2">
              {proxy.pausedSessions.map((ps) => (
                <div
                  key={ps.token}
                  className="flex items-center gap-2.5 px-3 py-1.5 rounded-[8px] text-[12px]"
                  style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                >
                  <span className="font-mono font-medium text-fg">{ps.agentId}</span>
                  <span className="font-mono num text-fg-secondary">
                    已用 ¥{ps.spendYuan.toFixed(2)} / 上限 ¥{ps.effectiveLimitYuan.toFixed(2)}
                  </span>
                  <button
                    onClick={async () => {
                      try {
                        await ipc.resumeProxyBudget(15, ps.token)
                        await onRefreshProxy()
                        onToast(`已放行 ${ps.agentId} 会话（临时追加 +¥15）`, 'success')
                      } catch (err) {
                        onToast(String(err), 'error')
                      }
                    }}
                    className="btn-primary !h-6 !px-2 text-[11px]"
                  >
                    放行 (+¥15)
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ================= PRIMARY FOCUS: Spend Overview + 14-Day Trend ================= */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div className="surface-card p-4">
            <div className="text-[12px] text-fg-tertiary">今日消耗</div>
            <div className="num font-mono text-[26px] font-semibold mt-1 text-fg">
              ¥{(proxy?.todaySpendYuan ?? 0).toFixed(2)}
            </div>
            <div className="text-[12px] text-fg-tertiary mt-1 num">
              长期日上限 ¥{budget.dailyHardLimitYuan}
              {proxy?.todayBonusYuan && proxy.todayBonusYuan > 0
                ? `（今日临时 +¥${proxy.todayBonusYuan.toFixed(0)}）`
                : ''}
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="text-[12px] text-fg-tertiary">近 14 日总计</div>
            <div className="num font-mono text-[26px] font-semibold mt-1 text-fg">
              ¥{(analytics?.totalCostYuan ?? 0).toFixed(2)}
            </div>
            <div className="text-[12px] text-fg-tertiary mt-1 num">
              {(((analytics?.totalInputTokens || 0) + (analytics?.totalOutputTokens || 0)) / 1000).toFixed(1)}K Tokens
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="text-[12px] text-fg-tertiary">智能省钱已省</div>
            <div className="num font-mono text-[26px] font-semibold mt-1" style={{ color: 'var(--brand)' }}>
              ¥{(proxy?.todaySavedYuan ?? 0).toFixed(2)}
            </div>
            <div className="text-[12px] text-fg-tertiary mt-1">
              跨协议自动适配已启用
            </div>
          </div>
        </div>

        {/* Single Clean Visual Chart + Model Breakdown */}
        {analytics && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <BarChart3 size={15} style={{ color: 'var(--brand)' }} />
                  近 14 日费用趋势
                </h2>
                <span className="font-mono num text-[11.5px] text-fg-tertiary">
                  共 {analytics.totalRequests} 次调用
                </span>
              </div>
              <div className="h-[132px] flex items-end gap-2.5 pt-3">
                {analytics.daily.map((d) => {
                  const pct = Math.max(10, Math.round((d.costYuan / maxDailyCost) * 100))
                  return (
                    <div key={d.day} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                      <span className="font-mono num text-[11px] text-fg-tertiary">
                        ¥{d.costYuan.toFixed(2)}
                      </span>
                      <div className="w-full h-[80px] flex items-end justify-center">
                        <div
                          className="w-full max-w-[34px] rounded-t-[6px] transition-all"
                          style={{ height: `${pct}%`, background: 'var(--brand)' }}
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
                    发起首次调用后，这里会展示每日费用柱图
                  </div>
                )}
              </div>
            </div>

            <div className="surface-card p-4 flex flex-col gap-3">
              <h2 className="text-[14px] font-semibold text-fg">常用模型占比</h2>
              <div className="flex flex-col gap-2.5 overflow-y-auto max-h-[144px]">
                {analytics.byModel.slice(0, 5).map((m) => (
                  <div key={m.model} className="flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="font-mono text-fg truncate">{m.model}</span>
                    <span className="font-mono num text-fg-secondary shrink-0">
                      ¥{m.costYuan.toFixed(2)}
                    </span>
                  </div>
                ))}
                {analytics.byModel.length === 0 && (
                  <div className="text-[12.5px] text-fg-tertiary py-8 text-center">暂无用量记录</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================= SECONDARY ZONE: Clean 2-Tab Control Panel ================= */}
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-1 p-1 rounded-[10px]" style={{ background: 'var(--bg-2)' }}>
            <button
              onClick={() => setSection('routing')}
              className="px-3.5 h-7 rounded-[7px] text-[12.5px] font-medium cursor-pointer"
              style={{
                background: section === 'routing' ? 'var(--select-bg)' : 'transparent',
                color: section === 'routing' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              智能省钱与预算
            </button>
            <button
              onClick={() => setSection('advanced')}
              className="px-3.5 h-7 rounded-[7px] text-[12.5px] font-medium cursor-pointer"
              style={{
                background: section === 'advanced' ? 'var(--select-bg)' : 'transparent',
                color: section === 'advanced' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              迁移、更新与高级设置
            </button>
          </div>
        </div>

        {section === 'routing' ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Custom Routing Rules */}
            <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <Zap size={15} style={{ color: 'var(--brand)' }} />
                  分流规则
                </h2>
                <div className="flex items-center gap-2">
                  <button onClick={() => void handleApplyPreset('save')} className="btn-ghost !h-7 !px-2.5 text-[12px]">
                    一键省钱
                  </button>
                  <button onClick={() => void handleApplyPreset('full')} className="btn-ghost !h-7 !px-2.5 text-[12px]">
                    满血直通
                  </button>
                  <button onClick={openNewRule} className="btn-primary !h-7 !px-3 text-[12px]">
                    <Plus size={13} />
                    <span>新建规则</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {rules.map((r) => (
                  <div
                    key={r.id}
                    className="p-3 rounded-[10px] flex items-center justify-between gap-3"
                    style={{ background: 'var(--bg-3)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-fg truncate">{r.name}</div>
                      <div className="font-mono text-[11.5px] text-fg-tertiary mt-0.5 truncate">
                        {r.sourcePattern} → <span style={{ color: 'var(--accent-text)' }}>{r.targetModel}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {r.estimatedSavingsPct > 0 && (
                        <span
                          className="badge-pill num"
                          style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                        >
                          省 {r.estimatedSavingsPct}%
                        </span>
                      )}
                      <button onClick={() => openEditRule(r)} className="btn-ghost !h-7 !w-7 !p-0" title="编辑">
                        <Pencil size={13} />
                      </button>
                      <button onClick={() => void handleDeleteRule(r.id)} className="btn-ghost !h-7 !w-7 !p-0" title="删除">
                        <Trash2 size={13} />
                      </button>
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={() => void handleToggleRule(r)}
                        className="w-4 h-4 accent-[var(--brand)] cursor-pointer"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Simple Daily Budget Limit */}
            <div className="surface-card p-4 flex flex-col justify-between gap-3">
              <div className="flex flex-col gap-3">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <AlertTriangle size={15} style={{ color: 'var(--warning)' }} />
                  预算上限保护
                </h2>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">单日硬上限（¥）</label>
                  <input
                    type="number"
                    value={budget.dailyHardLimitYuan}
                    onChange={(e) => setBudget({ ...budget, dailyHardLimitYuan: Number(e.target.value) })}
                    className="input-field num font-mono"
                  />
                </div>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">单会话上限（¥）</label>
                  <input
                    type="number"
                    value={budget.sessionHardLimitYuan}
                    onChange={(e) => setBudget({ ...budget, sessionHardLimitYuan: Number(e.target.value) })}
                    className="input-field num font-mono"
                  />
                </div>
              </div>
              <button onClick={handleSaveBudget} className="btn-primary w-full">
                保存预算设置
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {/* Compact Actions Row: Global Proxy, Migration, Auto-Update */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              <div className="surface-card p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-[14px] font-semibold text-fg flex items-center gap-2">
                    <Shield size={15} style={{ color: 'var(--brand)' }} />
                    全局路由接管
                  </div>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    让外部终端也经过本地路由与省钱规则，退出客户端自动还原。
                  </p>
                </div>
                <button
                  onClick={handleToggleGlobal}
                  disabled={togglingGlobal}
                  className={proxy?.globalTakeoverEnabled ? 'btn-primary w-full' : 'btn-secondary w-full'}
                >
                  {togglingGlobal
                    ? '处理中...'
                    : proxy?.globalTakeoverEnabled
                      ? '已开启（点击还原直连）'
                      : '开启全局接管'}
                </button>
              </div>

              <div className="surface-card p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-[14px] font-semibold text-fg flex items-center gap-2">
                    <Lock size={15} style={{ color: 'var(--brand)' }} />
                    整包配置迁移
                  </div>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    换机一键备份或恢复全部密钥、路由规则与 MCP 配置（AES-256 加密）。
                  </p>
                </div>
                <button onClick={() => setMigModalOpen(true)} className="btn-secondary w-full">
                  <Download size={14} />
                  <span>导出 / 导入配置包</span>
                </button>
              </div>

              <div className="surface-card p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-[14px] font-semibold text-fg flex items-center gap-2">
                    <CheckCircle2 size={15} style={{ color: 'var(--success-text)' }} />
                    客户端版本更新
                  </div>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    当前版本 v0.1.7，支持检测 GitHub 最新版并应用内直下更新。
                  </p>
                </div>
                {updateInfo?.hasUpdate ? (
                  <button
                    onClick={async () => {
                      if (updateInfo.assetUrl && updateInfo.assetName) {
                        await ipc.downloadInstallUpdate(updateInfo.assetUrl, updateInfo.assetName)
                      } else {
                        await ipc.openExternal(updateInfo.releaseUrl)
                      }
                    }}
                    className="btn-primary w-full"
                  >
                    下载 v{updateInfo.latestVersion}
                  </button>
                ) : (
                  <button onClick={handleCheckUpdate} disabled={checkingUpdate} className="btn-secondary w-full">
                    <RefreshCw size={13} className={checkingUpdate ? 'animate-spin' : ''} />
                    <span>{checkingUpdate ? '检查中...' : '检查更新'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Compact Recent Requests */}
            <div className="surface-card overflow-hidden">
              <div
                className="px-4 py-3 flex items-center justify-between"
                style={{ borderBottom: '1px solid var(--border-subtle)' }}
              >
                <span className="text-[13.5px] font-semibold text-fg">最近调用明细</span>
                <button onClick={() => void loadAll()} className="btn-ghost !h-7 text-[12px]">
                  <RefreshCw size={12} />
                  <span>刷新</span>
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr
                      className="text-[11.5px] text-fg-tertiary"
                      style={{ borderBottom: '1px solid var(--border-subtle)' }}
                    >
                      <th className="py-2 px-4 font-medium">工具</th>
                      <th className="py-2 px-4 font-medium">模型</th>
                      <th className="py-2 px-4 font-medium">状态</th>
                      <th className="py-2 px-4 font-medium">Tokens</th>
                      <th className="py-2 px-4 font-medium">费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.slice(0, 12).map((l) => (
                      <tr
                        key={l.id}
                        className="text-[12px]"
                        style={{ borderBottom: '1px solid var(--border-subtle)' }}
                      >
                        <td className="py-2 px-4 font-mono">{l.agentId}</td>
                        <td className="py-2 px-4 font-mono text-fg-secondary">{l.routedModel}</td>
                        <td className="py-2 px-4 font-mono num">{l.statusCode}</td>
                        <td className="py-2 px-4 font-mono num text-fg-secondary">
                          {l.inputTokens + l.outputTokens}
                        </td>
                        <td className="py-2 px-4 font-mono num">¥{l.estimatedCostYuan.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Custom Routing Rule CRUD Modal */}
      {ruleModalOpen && (
        <div className="modal-backdrop" onClick={() => setRuleModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[460px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[15px] font-semibold text-fg">
                {editRuleId ? '编辑分流规则' : '新建分流规则'}
              </h3>
              <button onClick={() => setRuleModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <div>
                <label className="text-[12px] text-fg-secondary block mb-1">规则名称</label>
                <input value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="如：摘要任务自动走轻享档" className="input-field" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">匹配场景</label>
                  <select
                    value={ruleIntent}
                    onChange={(e) => setRuleIntent(e.target.value as ProxyRoutingRule['matchIntent'])}
                    className="input-field"
                  >
                    <option value="subagent">子任务</option>
                    <option value="compact">上下文压缩</option>
                    <option value="fast">快速查询</option>
                    <option value="model-alias">模型名替换</option>
                    <option value="main">全部主请求</option>
                  </select>
                </div>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">预估节省 (%)</label>
                  <input type="number" value={ruleSavings} onChange={(e) => setRuleSavings(Number(e.target.value))} className="input-field num font-mono" />
                </div>
              </div>
              <div>
                <label className="text-[12px] text-fg-secondary block mb-1">源模型匹配（支持 * 通配）</label>
                <input value={ruleSource} onChange={(e) => setRuleSource(e.target.value)} className="input-field font-mono" />
              </div>
              <div>
                <label className="text-[12px] text-fg-secondary block mb-1">改写目标模型</label>
                <input value={ruleTargetModel} onChange={(e) => setRuleTargetModel(e.target.value)} className="input-field font-mono" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button onClick={() => setRuleModalOpen(false)} className="btn-secondary">取消</button>
                <button onClick={handleSaveRule} className="btn-primary">保存规则</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Encrypted Config Bundle Modal */}
      {migModalOpen && (
        <div className="modal-backdrop" onClick={() => setMigModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[540px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg flex items-center gap-2">
                <Lock size={15} style={{ color: 'var(--brand)' }} />
                整包配置导出与导入
              </h3>
              <button onClick={() => setMigModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-4">
              <div className="p-3.5 rounded-[10px] flex flex-col gap-2.5" style={{ background: 'var(--bg-3)' }}>
                <div className="text-[13px] font-semibold text-fg">导出迁移包</div>
                <label className="flex items-center gap-2 text-[12px] text-fg-secondary cursor-pointer">
                  <input type="checkbox" checked={includeSecrets} onChange={(e) => setIncludeSecrets(e.target.checked)} className="accent-[var(--brand)]" />
                  <span>包含加密 API Key（需设置 ≥6 位保护口令）</span>
                </label>
                {includeSecrets && (
                  <input
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="输入导出加密口令（至少 6 位）"
                    className="input-field"
                  />
                )}
                <button onClick={handleExportBundle} className="btn-primary">
                  <Download size={14} />
                  <span>导出配置包</span>
                </button>
              </div>

              <div className="p-3.5 rounded-[10px] flex flex-col gap-2.5" style={{ background: 'var(--bg-3)' }}>
                <div className="text-[13px] font-semibold text-fg">导入迁移包</div>
                <textarea
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                  rows={4}
                  placeholder="粘贴配置包 JSON 内容..."
                  className="input-field !h-auto py-2 font-mono text-[11.5px]"
                />
                <input
                  type="password"
                  value={importPass}
                  onChange={(e) => setImportPass(e.target.value)}
                  placeholder="如果包含加密密钥，请输入口令"
                  className="input-field"
                />
                <button onClick={handleImportBundle} className="btn-secondary">
                  <Upload size={14} />
                  <span>导入配置</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
