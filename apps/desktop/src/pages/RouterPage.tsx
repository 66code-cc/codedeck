import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Calendar,
  FlaskConical,
} from 'lucide-react'
import {
  ipc,
  readCloudUsageCache,
  writeCloudUsageCache,
  type AuthState,
  type ChannelHealthSummary,
  type CloudUsageBundle,
  type ProtocolDiagnosticEvent,
  type ProxyRoutingTestResult,
} from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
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
  auth: AuthState | null
  proxy: ProxyStatus | null
  providers: ProviderConfig[]
  onRefreshProxy: () => Promise<void>
  onSyncCloudTodaySpend?: (yuan: number) => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

type TimeRangePreset = '24h' | 'today' | '7d' | '30d' | 'custom'
type UsageSourceMode = 'cloud' | 'local'

const GLOBAL_TAKEOVER_AGENTS = [
  'claude-code',
  'codex',
  'chatgpt-app',
  'claude-app',
  'gemini-cli',
  'opencode',
  'dsh',
  'cursor-ide',
]

function formatLocalDateInput(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function computeTimeWindow(
  preset: TimeRangePreset,
  customStart: string,
  customEnd: string,
): {
  sinceTs: number
  untilTs: number
  days: number
  isHourly: boolean
  startDate: string
  endDate: string
  granularity: 'hour' | 'day'
} {
  const now = new Date()
  const nowSec = Math.floor(now.getTime() / 1000)
  const todayStr = formatLocalDateInput(now)
  if (preset === '24h') {
    const yesterday = new Date(now.getTime() - 86400 * 1000)
    return {
      sinceTs: nowSec - 86400,
      untilTs: nowSec,
      days: 1,
      isHourly: true,
      startDate: formatLocalDateInput(yesterday),
      endDate: todayStr,
      granularity: 'hour',
    }
  }
  if (preset === 'today') {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    return {
      sinceTs: Math.floor(start.getTime() / 1000),
      untilTs: nowSec,
      days: 1,
      isHourly: true,
      startDate: todayStr,
      endDate: todayStr,
      granularity: 'hour',
    }
  }
  if (preset === '7d') {
    const start = new Date(now)
    start.setDate(start.getDate() - 6)
    return {
      sinceTs: nowSec - 7 * 86400,
      untilTs: nowSec,
      days: 7,
      isHourly: false,
      startDate: formatLocalDateInput(start),
      endDate: todayStr,
      granularity: 'day',
    }
  }
  if (preset === '30d') {
    const start = new Date(now)
    start.setDate(start.getDate() - 29)
    return {
      sinceTs: nowSec - 30 * 86400,
      untilTs: nowSec,
      days: 30,
      isHourly: false,
      startDate: formatLocalDateInput(start),
      endDate: todayStr,
      granularity: 'day',
    }
  }
  // custom
  const s = new Date(`${customStart}T00:00:00`)
  const e = new Date(`${customEnd}T23:59:59`)
  const sinceTs = Number.isNaN(s.getTime()) ? nowSec - 7 * 86400 : Math.floor(s.getTime() / 1000)
  const untilTs = Number.isNaN(e.getTime()) ? nowSec : Math.floor(e.getTime() / 1000)
  const span = Math.max(3600, untilTs - sinceTs)
  const isHourly = span <= 48 * 3600
  return {
    sinceTs: Math.min(sinceTs, untilTs),
    untilTs: Math.max(sinceTs, untilTs),
    days: Math.max(1, Math.ceil(span / 86400)),
    isHourly,
    startDate: customStart || todayStr,
    endDate: customEnd || todayStr,
    granularity: isHourly ? 'hour' : 'day',
  }
}

export const RouterPage: React.FC<RouterPageProps> = ({
  auth,
  proxy,
  providers,
  onRefreshProxy,
  onSyncCloudTodaySpend,
  onToast,
}) => {
  const { pick } = useI18n()
  const [section, setSection] = useState<'routing' | 'advanced'>('routing')
  const [sourceMode, setSourceMode] = useState<UsageSourceMode>(() =>
    auth?.loggedIn ? 'cloud' : 'local',
  )
  const userPickedSourceRef = useRef(false)
  const [rangePreset, setRangePreset] = useState<TimeRangePreset>('7d')
  const [customStart, setCustomStart] = useState(() => {
    const d = new Date()
    d.setDate(d.getDate() - 7)
    return formatLocalDateInput(d)
  })
  const [customEnd, setCustomEnd] = useState(() => formatLocalDateInput(new Date()))
  const cacheKey = `${rangePreset}|${customStart}|${customEnd}`
  const [cloudData, setCloudData] = useState<CloudUsageBundle | null>(() =>
    auth?.loggedIn ? readCloudUsageCache(`7d|${(() => { const d = new Date(); d.setDate(d.getDate() - 7); return formatLocalDateInput(d) })()}|${formatLocalDateInput(new Date())}`) : null,
  )
  const [refreshing, setRefreshing] = useState(false)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>('')
  const localReqIdRef = useRef(0)
  const cloudReqIdRef = useRef(0)
  const lastCloudFetchMsRef = useRef(0)

  useEffect(() => {
    if (!auth?.loggedIn) {
      setCloudData(null)
      return
    }
    setCloudData(readCloudUsageCache(cacheKey))
  }, [auth?.loggedIn, cacheKey])

  useEffect(() => {
    if (!auth?.loggedIn) {
      if (sourceMode === 'cloud') setSourceMode('local')
      userPickedSourceRef.current = false
    } else if (!userPickedSourceRef.current && sourceMode !== 'cloud') {
      setSourceMode('cloud')
    }
  }, [auth?.loggedIn, sourceMode])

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
  const [diagnostics, setDiagnostics] = useState<ProtocolDiagnosticEvent[]>([])

  // Live Routing Rule Tester
  const [testModel, setTestModel] = useState('claude-sonnet-5-5')
  const [testIntent, setTestIntent] = useState('subagent')
  const [testResult, setTestResult] = useState<ProxyRoutingTestResult | null>(null)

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

  const timeWindow = useMemo(
    () => computeTimeWindow(rangePreset, customStart, customEnd),
    [rangePreset, customStart, customEnd],
  )

  const loadLocal = useCallback(async () => {
    const reqId = ++localReqIdRef.current
    try {
      const [r, b, l, an, diag] = await Promise.all([
        ipc.listRoutingRules(),
        ipc.getProxyBudget(),
        ipc.listProxyLogs(50, timeWindow.sinceTs, timeWindow.untilTs),
        ipc.getProxyAnalytics({
          days: timeWindow.days,
          sinceTs: timeWindow.sinceTs,
          untilTs: timeWindow.untilTs,
        }),
        ipc.listProtocolDiagnostics(20, false).catch(() => []),
        onRefreshProxy(),
      ])
      if (reqId !== localReqIdRef.current) return
      setRules(r)
      setBudget(b)
      setLogs(l)
      setAnalytics(an)
      setDiagnostics(diag)
      setLastUpdatedAt(new Date().toLocaleTimeString())
    } catch {
      // keep previous snapshot on transient read errors
    }
  }, [timeWindow, onRefreshProxy])

  const loadCloud = useCallback(async () => {
    if (!auth?.loggedIn) return
    const reqId = ++cloudReqIdRef.current
    lastCloudFetchMsRef.current = Date.now()
    try {
      const cloud = await ipc.get66codeCloudUsage({
        startDate: timeWindow.startDate,
        endDate: timeWindow.endDate,
        granularity: timeWindow.granularity,
        sinceTs: rangePreset === '24h' ? timeWindow.sinceTs : undefined,
        untilTs: rangePreset === '24h' ? timeWindow.untilTs : undefined,
      })
      if (reqId !== cloudReqIdRef.current) return
      if (cloud) {
        setCloudData(cloud)
        writeCloudUsageCache(cacheKey, cloud)
        if (onSyncCloudTodaySpend) {
          onSyncCloudTodaySpend(cloud.todaySpendYuan)
        }
        setLastUpdatedAt(new Date().toLocaleTimeString())
      }
    } catch {
      // keep cached/previous cloud data visible on network hiccup
    }
  }, [auth?.loggedIn, timeWindow, rangePreset, cacheKey, onSyncCloudTodaySpend])

  const loadHealth = useCallback(async () => {
    try {
      const h = await ipc.get66codeChannelStatus()
      setHealth(h)
    } catch {
      // ignore transient connectivity check failures
    }
  }, [])

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true)
      const localP = loadLocal()
      const cloudP = loadCloud()
      const healthP = loadHealth()
      try {
        await Promise.allSettled([localP, cloudP, healthP])
      } finally {
        if (!silent) setRefreshing(false)
      }
    },
    [loadLocal, loadCloud, loadHealth],
  )

  useEffect(() => {
    void loadAll(false)
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void loadAll(true)
    }, 5_000)

    const refreshOnVisible = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      void loadLocal()
      if (Date.now() - lastCloudFetchMsRef.current > 2_000) {
        void loadCloud()
      }
    }
    window.addEventListener('focus', refreshOnVisible)
    document.addEventListener('visibilitychange', refreshOnVisible)

    let unlisten: (() => void) | null = null
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    void ipc
      .listenEvent<{ ts: number }>('proxy:usage-updated', () => {
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          void loadLocal()
          if (auth?.loggedIn && Date.now() - lastCloudFetchMsRef.current > 3_000) {
            void loadCloud()
          }
        }, 250)
      })
      .then((fn) => {
        unlisten = fn
      })

    return () => {
      clearInterval(timer)
      if (debounceTimer) clearTimeout(debounceTimer)
      if (unlisten) unlisten()
      window.removeEventListener('focus', refreshOnVisible)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }, [loadAll, loadLocal, loadCloud, auth?.loggedIn])

  const handleToggleGlobal = async () => {
    if (togglingGlobal) return
    setTogglingGlobal(true)
    const next = !proxy?.globalTakeoverEnabled
    try {
      const updated = await ipc.toggleGlobalProxy(next, GLOBAL_TAKEOVER_AGENTS)
      await onRefreshProxy()
      if (next && updated?.takeoverWarnings && updated.takeoverWarnings.length > 0) {
        onToast(
          pick(
            `已开启全局路由接管（未安装工具已跳过）`,
            `Global routing enabled (uninstalled tools skipped)`,
          ),
          'success',
        )
      } else {
        onToast(
          next
            ? pick(
                '已开启全局智能路由（所有工具请求将经本地代理分流并采集用量，退出自动还原）',
                'Global routing enabled (rules & usage active; auto-restores on exit)',
              )
            : pick('已切换回直连模式', 'Switched back to direct mode'),
          'success',
        )
      }
    } catch (err) {
      await onRefreshProxy()
      onToast(String(err), 'error')
    } finally {
      setTogglingGlobal(false)
    }
  }

  const handleTestRouting = async () => {
    try {
      const res = await ipc.testProxyRouting(testModel.trim() || 'claude-sonnet-5-5', testIntent)
      setTestResult(res)
    } catch (err) {
      onToast(String(err), 'error')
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
      onToast(
        pick('请填写规则名称、源模型与目标模型', 'Please fill rule name, source & target model'),
        'error',
      )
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
    onToast(pick('路由规则已生效', 'Routing rule saved'), 'success')
  }

  const handleDeleteRule = async (id: string) => {
    await ipc.deleteRoutingRule(id)
    setRules((prev) => prev.filter((r) => r.id !== id))
    onToast(pick('已删除规则', 'Rule deleted'), 'info')
  }

  const handleApplyPreset = async (mode: 'save' | 'full') => {
    for (const r of rules) {
      const enabled = mode === 'save' ? true : r.matchIntent === 'model-alias'
      await ipc.saveRoutingRule({ ...r, enabled })
    }
    await loadAll()
    onToast(
      mode === 'save'
        ? pick('已启用智能省钱模式', 'Smart Savings preset enabled')
        : pick('已切换为原模型直通模式', 'Full Pass-Through preset enabled'),
      'success',
    )
  }

  const handleSaveBudget = async () => {
    await ipc.updateProxyBudget(budget)
    onToast(pick('预算上限已更新', 'Budget limits updated'), 'success')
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
        pick(
          `已导出迁移包（${res.providersCount} 密钥源 · ${res.routingRulesCount} 规则）`,
          `Exported bundle (${res.providersCount} providers · ${res.routingRulesCount} rules)`,
        ),
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleImportBundle = async () => {
    if (!importJson.trim()) {
      onToast(pick('请先粘贴或选择迁移包文件', 'Paste or select a bundle file first'), 'error')
      return
    }
    try {
      const summary = await ipc.importConfigBundle(importJson, importPass || undefined)
      setMigModalOpen(false)
      setImportJson('')
      setImportPass('')
      await loadAll()
      await onRefreshProxy()
      onToast(
        pick(
          `导入完成：恢复 ${summary.providersImported} 个供应商、${summary.routingRulesImported} 条规则`,
          `Imported ${summary.providersImported} providers & ${summary.routingRulesImported} rules`,
        ),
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
          ? pick(`发现新版本 v${info.latestVersion}`, `New version v${info.latestVersion} available`)
          : pick(`当前已是最新版 v${info.currentVersion}`, `Up to date (v${info.currentVersion})`),
        'info',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const activeAnalytics =
    sourceMode === 'cloud' && cloudData ? cloudData.analytics : analytics
  const activeLogs = sourceMode === 'cloud' && cloudData ? cloudData.logs : logs
  const effectiveTodaySpend =
    sourceMode === 'cloud' && cloudData
      ? cloudData.todaySpendYuan
      : (proxy?.todaySpendYuan ?? 0)
  const maxDailyCost = Math.max(...(activeAnalytics?.daily.map((d) => d.costYuan) || [0.1]), 0.1)

  const rangeLabel = (() => {
    switch (rangePreset) {
      case '24h':
        return pick('近 24 小时', 'Last 24h')
      case 'today':
        return pick('今天', 'Today')
      case '7d':
        return pick('近 7 天', 'Last 7 Days')
      case '30d':
        return pick('近 30 天', 'Last 30 Days')
      case 'custom':
        return `${customStart} ~ ${customEnd}`
    }
  })()

  const statusTone =
    health?.overall === 'offline'
      ? {
          bg: 'var(--danger-soft)',
          fg: 'var(--danger-text)',
          dot: 'var(--probe-err)',
          label: pick('服务暂不可达', 'Service Unreachable'),
        }
      : health?.overall === 'degraded'
        ? {
            bg: 'var(--warning-soft)',
            fg: 'var(--warning-text)',
            dot: 'var(--probe-warn)',
            label: pick('网络略有波动', 'Network Degraded'),
          }
        : {
            bg: 'var(--success-soft)',
            fg: 'var(--success-text)',
            dot: 'var(--probe-ok)',
            label: pick('服务畅通', 'Operational'),
          }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1140px] mx-auto flex flex-col gap-5">
        {/* Clean Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">
              {pick('用量与智能路由', 'Usage & Smart Routing')}
            </h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              {pick(
                '按时间段追踪真实消耗、实时开启省钱分流与每日预算保护。',
                'Track real spend by time window, enable smart cost routing, and enforce budget guardrails.',
              )}
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
            {proxy?.budgetPaused && (
              <button
                onClick={async () => {
                  try {
                    await ipc.resumeProxyBudget(20)
                    await onRefreshProxy()
                    onToast(
                      pick(
                        '已为今日临时加额 +¥20（长期日限额不变，明日自动恢复）',
                        'Added +¥20 temporary headroom for today',
                      ),
                      'success',
                    )
                  } catch (err) {
                    onToast(String(err), 'error')
                  }
                }}
                className="btn-primary !h-8"
                style={{ background: 'var(--warning)' }}
              >
                <Play size={13} />
                <span>{pick('今日临时加额 (+¥20)', 'Resume Today (+¥20)')}</span>
              </button>
            )}
            <button
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-2 h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer transition-opacity hover:opacity-85"
              style={{ background: statusTone.bg, color: statusTone.fg }}
              title={pick('点击重新检测服务连通性', 'Click to re-check connectivity')}
            >
              <span className="w-2 h-2 rounded-full" style={{ background: statusTone.dot }} />
              <span>{statusTone.label}</span>
              {health && health.latencyMs > 0 && health.overall !== 'offline' && (
                <span className="font-mono num opacity-80">{health.latencyMs}ms</span>
              )}
            </button>
          </div>
        </div>

        {/* Live Traffic Routing Status Strip (makes routing & usage immediately actionable!) */}
        <div
          className="surface-card px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          style={{
            borderColor: proxy?.globalTakeoverEnabled
              ? 'var(--accent-border)'
              : 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                background: proxy?.globalTakeoverEnabled ? 'var(--probe-ok)' : 'var(--probe-warn)',
              }}
            />
            <div className="text-[12.5px] text-fg-secondary">
              {proxy?.globalTakeoverEnabled ? (
                <>
                  <strong className="text-fg font-medium">
                    {pick('本地智能路由已接管', 'Global Routing Active')}
                  </strong>{' '}
                  <span className="font-mono">({proxy.baseUrl})</span> ·{' '}
                  {pick(
                    '所有工具的请求都会实时经过分流规则并记录用量，退出客户端自动还原。',
                    'All agent traffic routes through local rules & usage tracking (auto-restores on exit).',
                  )}
                </>
              ) : (
                <>
                  <strong className="text-fg font-medium">
                    {pick('当前为直连模式', 'Direct Mode Active')}
                  </strong>{' '}
                  ·{' '}
                  {pick(
                    '仅工作台终端会经过本地代理；点击右侧开启「全局路由接管」后，快速开始与外部工具也会实时生效分流规则并采集用量。',
                    'Enable Global Takeover so Quick Start & external tools also trigger routing rules and usage logging.',
                  )}
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleGlobal()}
            disabled={togglingGlobal}
            className={proxy?.globalTakeoverEnabled ? 'btn-secondary !h-8 text-[12px]' : 'btn-primary !h-8 text-[12px]'}
          >
            <Shield size={13} />
            <span>
              {togglingGlobal
                ? pick('处理中...', 'Applying...')
                : proxy?.globalTakeoverEnabled
                  ? pick('已接管（切回直连）', 'Disable Takeover')
                  : pick('开启全局路由接管', 'Enable Global Takeover')}
            </span>
          </button>
        </div>

        {/* Per-Session Budget Circuit Breaker Resume Banner */}
        {proxy?.pausedSessions && proxy.pausedSessions.length > 0 && (
          <div
            className="surface-card p-3.5 flex flex-col gap-2"
            style={{ background: 'var(--warning-soft)', borderColor: 'var(--warning)' }}
          >
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--warning-text)' }}>
              {pick(
                '以下终端会话已触发单会话预算上限（其它会话不受影响）：',
                'These sessions reached their per-session budget limit:',
              )}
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
                    ¥{ps.spendYuan.toFixed(2)} / ¥{ps.effectiveLimitYuan.toFixed(2)}
                  </span>
                  <button
                    onClick={async () => {
                      try {
                        await ipc.resumeProxyBudget(15, ps.token)
                        await onRefreshProxy()
                        onToast(
                          pick(`已放行 ${ps.agentId} 会话（临时追加 +¥15）`, `Resumed ${ps.agentId} (+¥15)`),
                          'success',
                        )
                      } catch (err) {
                        onToast(String(err), 'error')
                      }
                    }}
                    className="btn-primary !h-6 !px-2 text-[11px]"
                  >
                    {pick('放行 (+¥15)', 'Resume (+¥15)')}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ================= TIME-RANGE & SOURCE FILTER BAR ================= */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {auth?.loggedIn && (
              <div
                className="flex items-center gap-1 p-1 rounded-[9px]"
                style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    userPickedSourceRef.current = true
                    setSourceMode('cloud')
                  }}
                  className="px-2.5 h-7 rounded-[6px] text-[12px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: sourceMode === 'cloud' ? 'var(--select-bg)' : 'transparent',
                    color: sourceMode === 'cloud' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  {pick('66code 云端实账', '66code Cloud')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    userPickedSourceRef.current = true
                    setSourceMode('local')
                  }}
                  className="px-2.5 h-7 rounded-[6px] text-[12px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: sourceMode === 'local' ? 'var(--select-bg)' : 'transparent',
                    color: sourceMode === 'local' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  {pick('本地代理监控', 'Local Proxy')}
                </button>
              </div>
            )}

            <div
              className="flex flex-wrap items-center gap-1 p-1 rounded-[9px]"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
            >
              {(
                [
                  ['24h', pick('24 小时', '24h')],
                  ['today', pick('今天', 'Today')],
                  ['7d', pick('7 天', '7 Days')],
                  ['30d', pick('30 天', '30 Days')],
                  ['custom', pick('自定义', 'Custom')],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRangePreset(id)}
                  className="px-3 h-7 rounded-[6px] text-[12px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: rangePreset === id ? 'var(--select-bg)' : 'transparent',
                    color: rangePreset === id ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 text-[12px]">
            {rangePreset === 'custom' && (
              <>
                <Calendar size={13} className="text-fg-tertiary" />
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="input-field !h-8 !w-auto font-mono text-[12px]"
                />
                <span className="text-fg-tertiary">→</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="input-field !h-8 !w-auto font-mono text-[12px]"
                />
              </>
            )}
            <button
              type="button"
              onClick={() => void loadAll(false)}
              disabled={refreshing}
              className="btn-ghost !h-8 !px-2.5 text-[12px]"
              title={pick('本地请求结束实时推送 · 每 5 秒自动刷新，点击立即拉取最新用量', 'Real-time local updates · Auto-refreshes every 5s')}
            >
              <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
              <span className="font-mono num text-fg-tertiary">
                {lastUpdatedAt || pick('刷新', 'Refresh')}
              </span>
            </button>
          </div>
        </div>

        {/* ================= PRIMARY FOCUS: Spend Overview + Dynamic Trend ================= */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div className="surface-card p-4">
            <div className="text-[12px] text-fg-tertiary">
              {sourceMode === 'cloud' ? pick('今日云端实耗', 'Today Cloud Spend') : pick('今日代理消耗', 'Today Proxy Spend')}
            </div>
            <div className="num font-mono text-[26px] font-semibold mt-1 text-fg">
              ¥{effectiveTodaySpend.toFixed(2)}
            </div>
            <div className="text-[12px] text-fg-tertiary mt-1 num">
              {sourceMode === 'cloud' && cloudData
                ? pick(
                    `今日 ${cloudData.todayRequests} 次 · ${(cloudData.todayTokens / 1000).toFixed(1)}K Tokens`,
                    `${cloudData.todayRequests} calls · ${(cloudData.todayTokens / 1000).toFixed(1)}K Tokens`,
                  )
                : `${pick('长期日上限', 'Daily Limit')} ¥${budget.dailyHardLimitYuan}${
                    proxy?.todayBonusYuan && proxy.todayBonusYuan > 0
                      ? pick(
                          `（今日临时 +¥${proxy.todayBonusYuan.toFixed(0)}）`,
                          ` (+¥${proxy.todayBonusYuan.toFixed(0)} temp)`,
                        )
                      : ''
                  }`}
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="text-[12px] text-fg-tertiary">
              {rangeLabel} {pick('总消耗', 'Total')}
            </div>
            <div className="num font-mono text-[26px] font-semibold mt-1 text-fg">
              ¥{(activeAnalytics?.totalCostYuan ?? 0).toFixed(2)}
            </div>
            <div className="text-[12px] text-fg-tertiary mt-1 num">
              {(
                ((activeAnalytics?.totalInputTokens || 0) + (activeAnalytics?.totalOutputTokens || 0)) /
                1000
              ).toFixed(1)}
              K Tokens · {activeAnalytics?.totalRequests ?? 0} {pick('次调用', 'calls')}
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="text-[12px] text-fg-tertiary">
              {sourceMode === 'cloud' && cloudData
                ? pick('实时吞吐（RPM / TPM）', 'Live Throughput')
                : pick('智能省钱已省', 'Saved by Routing')}
            </div>
            <div className="num font-mono text-[26px] font-semibold mt-1" style={{ color: 'var(--brand)' }}>
              {sourceMode === 'cloud' && cloudData
                ? `${cloudData.rpm.toFixed(1)} RPM`
                : `¥${(proxy?.todaySavedYuan ?? 0).toFixed(2)}`}
            </div>
            <div className="text-[12px] text-fg-tertiary mt-1 font-mono num">
              {sourceMode === 'cloud' && cloudData
                ? `${Math.round(cloudData.tpm).toLocaleString()} TPM · ${pick('省钱', 'Saved')} ¥${(proxy?.todaySavedYuan ?? 0).toFixed(2)}`
                : pick('跨协议自动适配已启用', 'Cross-protocol bridge active')}
            </div>
          </div>
        </div>

        {/* Single Clean Visual Chart + Model Breakdown */}
        {activeAnalytics && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <BarChart3 size={15} style={{ color: 'var(--brand)' }} />
                  {rangeLabel}{' '}
                  {timeWindow.isHourly
                    ? pick('分时费用趋势', 'Hourly Spend')
                    : pick('每日费用趋势', 'Daily Spend')}
                </h2>
                <span className="font-mono num text-[11.5px] text-fg-tertiary">
                  {pick(`共 ${activeAnalytics.totalRequests} 次调用`, `${activeAnalytics.totalRequests} requests`)}
                </span>
              </div>
              <div className="min-h-[152px] flex items-end gap-2.5 pt-2 pb-3 overflow-x-auto">
                {activeAnalytics.daily.map((d) => {
                  const pct = Math.max(10, Math.round((d.costYuan / maxDailyCost) * 100))
                  const label = timeWindow.isHourly
                    ? d.day.replace(/^\d{4}-/, '').slice(-5)
                    : d.day.slice(-5)
                  return (
                    <div
                      key={d.day}
                      className="flex-1 flex flex-col items-center gap-1.5 min-w-[46px] shrink-0"
                    >
                      <span className="font-mono num text-[11px] leading-4 text-fg-tertiary whitespace-nowrap shrink-0">
                        ¥{d.costYuan.toFixed(2)}
                      </span>
                      <div className="w-full h-[84px] flex items-end justify-center shrink-0">
                        <div
                          className="w-full max-w-[32px] rounded-t-[6px] transition-all"
                          style={{ height: `${pct}%`, background: 'var(--brand)' }}
                          title={`${d.day}: ¥${d.costYuan.toFixed(3)} (${d.requests} reqs)`}
                        />
                      </div>
                      <span className="font-mono num text-[11px] leading-4 text-fg-tertiary whitespace-nowrap shrink-0">
                        {label}
                      </span>
                    </div>
                  )
                })}
                {activeAnalytics.daily.length === 0 && (
                  <div className="w-full min-h-[120px] flex items-center justify-center text-[12.5px] text-fg-tertiary text-center px-4">
                    {sourceMode === 'cloud'
                      ? pick('该时间范围内暂无 66code 调用记录', 'No 66code API calls in this time window')
                      : pick(
                          '当前时间范围内暂无本地代理记录；开启上方「全局路由接管」后所有调用将实时计入本地代理监控',
                          'No local proxy traffic in this window. Enable Global Takeover above to route traffic through 127.0.0.1.',
                        )}
                  </div>
                )}
              </div>
            </div>

            <div className="surface-card p-4 flex flex-col gap-3">
              <h2 className="text-[14px] font-semibold text-fg">
                {pick('模型消耗分布', 'Spend by Model')}
              </h2>
              <div className="flex flex-col gap-2.5 overflow-y-auto max-h-[144px]">
                {activeAnalytics.byModel.slice(0, 6).map((m) => (
                  <div key={m.model} className="flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="font-mono text-fg truncate">{m.model}</span>
                    <span className="font-mono num text-fg-secondary shrink-0">
                      ¥{m.costYuan.toFixed(2)}
                    </span>
                  </div>
                ))}
                {activeAnalytics.byModel.length === 0 && (
                  <div className="text-[12.5px] text-fg-tertiary py-8 text-center">
                    {pick('暂无用量记录', 'No records')}
                  </div>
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
              {pick('智能分流与预算', 'Routing Rules & Budget')}
            </button>
            <button
              onClick={() => setSection('advanced')}
              className="px-3.5 h-7 rounded-[7px] text-[12.5px] font-medium cursor-pointer"
              style={{
                background: section === 'advanced' ? 'var(--select-bg)' : 'transparent',
                color: section === 'advanced' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              {pick('调用明细与迁移', 'Logs & Migration')}
            </button>
          </div>
        </div>

        {section === 'routing' ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Custom Routing Rules + Live Rule Tester */}
            <div className="surface-card p-4 lg:col-span-2 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <Zap size={15} style={{ color: 'var(--brand)' }} />
                  {pick('分流规则', 'Routing Rules')}
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void handleApplyPreset('save')}
                    className="btn-ghost !h-7 !px-2.5 text-[12px]"
                  >
                    {pick('一键省钱', 'Smart Savings')}
                  </button>
                  <button
                    onClick={() => void handleApplyPreset('full')}
                    className="btn-ghost !h-7 !px-2.5 text-[12px]"
                  >
                    {pick('满血直通', 'Pass-Through')}
                  </button>
                  <button onClick={openNewRule} className="btn-primary !h-7 !px-3 text-[12px]">
                    <Plus size={13} />
                    <span>{pick('新建规则', 'New Rule')}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {rules.map((r) => {
                  const displayRuleName = (() => {
                    switch (r.id) {
                      case 'rule-cc-subagent-lite':
                        return pick(r.name, 'Route Claude Code subagent / summaries to Lite (-75%)')
                      case 'rule-cc-compact-lite':
                        return pick(r.name, 'Route long-context compaction to Lite (-78%)')
                      case 'rule-codex-legacy-fix':
                        return pick(r.name, 'Auto-rewrite legacy gpt-5.5 alias → gpt-6.1-sol')
                      case 'rule-fast-deepseek':
                        return pick(r.name, 'Route fast lightweight queries to DeepSeek-V4.1-Flash (-85%)')
                      default:
                        return r.name
                    }
                  })()
                  return (
                  <div
                    key={r.id}
                    className="p-3 rounded-[10px] flex items-center justify-between gap-3"
                    style={{ background: 'var(--bg-3)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-fg truncate">{displayRuleName}</div>
                      <div className="font-mono text-[11.5px] text-fg-tertiary mt-0.5 truncate">
                        [{r.matchIntent}] {r.sourcePattern} →{' '}
                        <span style={{ color: 'var(--accent-text)' }}>{r.targetModel}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {r.estimatedSavingsPct > 0 && (
                        <span
                          className="badge-pill num"
                          style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                        >
                          {pick(`省 ${r.estimatedSavingsPct}%`, `-${r.estimatedSavingsPct}%`)}
                        </span>
                      )}
                      <button
                        onClick={() => openEditRule(r)}
                        className="btn-ghost !h-7 !w-7 !p-0"
                        title={pick('编辑', 'Edit')}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        onClick={() => void handleDeleteRule(r.id)}
                        className="btn-ghost !h-7 !w-7 !p-0"
                        title={pick('删除', 'Delete')}
                      >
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
                  )
                })}
              </div>

              {/* Live Routing Rule Verification Strip */}
              <div
                className="mt-1 p-3 rounded-[9px] flex flex-col gap-2"
                style={{ background: 'var(--bg-1)', border: '1px solid var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-medium text-fg flex items-center gap-1.5">
                    <FlaskConical size={13} style={{ color: 'var(--brand)' }} />
                    {pick('实时验证规则命中：', 'Test Routing Rule:')}
                  </span>
                  <input
                    value={testModel}
                    onChange={(e) => setTestModel(e.target.value)}
                    placeholder="claude-sonnet-5-5"
                    className="input-field !h-7 !w-44 font-mono text-[11.5px]"
                  />
                  <select
                    value={testIntent}
                    onChange={(e) => setTestIntent(e.target.value)}
                    className="input-field !h-7 !w-36 text-[11.5px]"
                  >
                    <option value="subagent">subagent</option>
                    <option value="compact">compact</option>
                    <option value="model-alias">model-alias</option>
                    <option value="fast">fast</option>
                    <option value="default">default</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleTestRouting()}
                    className="btn-secondary !h-7 text-[11.5px]"
                  >
                    {pick('立即测试', 'Simulate')}
                  </button>
                </div>
                {testResult && (
                  <div className="text-[11.5px] font-mono text-fg-secondary">
                    {testResult.matched ? (
                      <span style={{ color: 'var(--success-text)' }}>
                        ✓ {pick('命中规则', 'Matched')}: {testResult.matchedRuleName} →{' '}
                        <strong>{testResult.routedModel}</strong> ({testResult.targetProviderId})
                      </span>
                    ) : (
                      <span>
                        • {pick('直通原模型', 'Direct pass-through')}:{' '}
                        <strong>{testResult.routedModel}</strong> ({testResult.targetProviderId})
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Simple Daily Budget Limit */}
            <div className="surface-card p-4 flex flex-col justify-between gap-3">
              <div className="flex flex-col gap-3">
                <h2 className="text-[14px] font-semibold text-fg flex items-center gap-2">
                  <AlertTriangle size={15} style={{ color: 'var(--warning)' }} />
                  {pick('预算上限保护', 'Budget Guardrails')}
                </h2>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">
                    {pick('单日硬上限（¥）', 'Daily Hard Limit (¥)')}
                  </label>
                  <input
                    type="number"
                    value={budget.dailyHardLimitYuan}
                    onChange={(e) =>
                      setBudget({ ...budget, dailyHardLimitYuan: Number(e.target.value) })
                    }
                    className="input-field num font-mono"
                  />
                </div>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">
                    {pick('单会话上限（¥）', 'Per-Session Limit (¥)')}
                  </label>
                  <input
                    type="number"
                    value={budget.sessionHardLimitYuan}
                    onChange={(e) =>
                      setBudget({ ...budget, sessionHardLimitYuan: Number(e.target.value) })
                    }
                    className="input-field num font-mono"
                  />
                </div>
              </div>
              <button onClick={handleSaveBudget} className="btn-primary w-full">
                {pick('保存预算设置', 'Save Budget Limits')}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {/* Compact Actions Row */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <div className="surface-card p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-[14px] font-semibold text-fg flex items-center gap-2">
                    <Lock size={15} style={{ color: 'var(--brand)' }} />
                    {pick('整包配置迁移', 'Encrypted Config Migration')}
                  </div>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    {pick(
                      '换机一键备份或恢复全部密钥、路由规则与 MCP 配置（AES-256 加密）。',
                      'Export or restore all keys, routing rules, and MCP configs with AES-256 encryption.',
                    )}
                  </p>
                </div>
                <button onClick={() => setMigModalOpen(true)} className="btn-secondary w-full">
                  <Download size={14} />
                  <span>{pick('导出 / 导入配置包', 'Export / Import Bundle')}</span>
                </button>
              </div>

              <div className="surface-card p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-[14px] font-semibold text-fg flex items-center gap-2">
                    <CheckCircle2 size={15} style={{ color: 'var(--success-text)' }} />
                    {pick('客户端版本更新', 'App Updates')}
                  </div>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    {pick(
                      '支持检测官方高速源最新版并应用内一键静默升级。',
                      'Check official high-speed CDN releases and upgrade silently in-app.',
                    )}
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
                    {pick(`下载 v${updateInfo.latestVersion}`, `Download v${updateInfo.latestVersion}`)}
                  </button>
                ) : (
                  <button
                    onClick={handleCheckUpdate}
                    disabled={checkingUpdate}
                    className="btn-secondary w-full"
                  >
                    <RefreshCw size={13} className={checkingUpdate ? 'animate-spin' : ''} />
                    <span>
                      {checkingUpdate
                        ? pick('检查中...', 'Checking...')
                        : pick('检查更新', 'Check for Updates')}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Filtered Proxy Request Logs Table */}
            <div className="surface-card overflow-hidden">
              <div
                className="px-4 py-3 flex items-center justify-between"
                style={{ borderBottom: '1px solid var(--border-subtle)' }}
              >
                <span className="text-[13.5px] font-semibold text-fg">
                  {pick(`调用明细（${rangeLabel} · 最近 ${activeLogs.length} 条）`, `Recent Calls (${rangeLabel} · ${activeLogs.length})`)}
                </span>
                <button onClick={() => void loadAll(false)} className="btn-ghost !h-7 text-[12px]">
                  <RefreshCw size={12} />
                </button>
              </div>
              <div className="overflow-x-auto max-h-[320px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-[12px]">
                  <thead>
                    <tr style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}>
                      <th className="py-2 px-3.5 font-medium">{pick('时间', 'Time')}</th>
                      <th className="py-2 px-3 font-medium">{pick('工具', 'Agent')}</th>
                      <th className="py-2 px-3 font-medium">{pick('请求 → 路由模型', 'Model Route')}</th>
                      <th className="py-2 px-3 font-medium text-right">Tokens</th>
                      <th className="py-2 px-3.5 font-medium text-right">{pick('费用', 'Cost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeLogs.map((l) => (
                      <tr key={l.id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                        <td className="py-2 px-3.5 font-mono num text-fg-tertiary">
                          {new Date(l.ts * 1000).toLocaleTimeString()}
                        </td>
                        <td className="py-2 px-3 font-mono text-fg-secondary">{l.agentId}</td>
                        <td className="py-2 px-3 font-mono text-fg">
                          <div>
                            {l.requestedModel !== l.routedModel ? (
                              <>
                                <span className="text-fg-tertiary">{l.requestedModel}</span> →{' '}
                                <span style={{ color: 'var(--accent-text)' }}>{l.routedModel}</span>
                              </>
                            ) : (
                              l.routedModel
                            )}
                          </div>
                          {l.statusCode >= 400 && l.errorHint && (
                            <div
                              className="text-[11px] font-sans mt-0.5"
                              style={{ color: 'var(--danger-text)' }}
                            >
                              {l.errorHint}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono num text-fg-secondary">
                          {(l.inputTokens + l.outputTokens).toLocaleString()}
                        </td>
                        <td className="py-2 px-3.5 text-right font-mono num text-fg">
                          ¥{l.estimatedCostYuan.toFixed(4)}
                        </td>
                      </tr>
                    ))}
                    {activeLogs.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-fg-tertiary">
                          {pick('该时间段暂无调用记录', 'No calls in this time range')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Strictly Redacted Protocol Sanitizer & 4xx Breaker Diagnostics */}
            <div className="surface-card overflow-hidden">
              <div
                className="px-4 py-3 flex items-center justify-between"
                style={{ borderBottom: '1px solid var(--border-subtle)' }}
              >
                <span className="text-[13.5px] font-semibold text-fg">
                  {pick(
                    `协议校验与脱敏诊断（最近 ${diagnostics.length} 条）`,
                    `Redacted Protocol Diagnostics (${diagnostics.length})`,
                  )}
                </span>
                <span className="text-[11px] font-mono text-fg-tertiary">
                  {pick('仅含结构元数据 · 零正文', 'Metadata only · Zero body')}
                </span>
              </div>
              <div className="max-h-[220px] overflow-y-auto divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {diagnostics.map((d) => (
                  <div key={d.id} className="px-4 py-2.5 flex flex-col gap-1 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-fg">{d.summaryZh}</span>
                      <span className="font-mono num text-[11px] text-fg-tertiary shrink-0">
                        {new Date(d.ts * 1000).toLocaleTimeString()} · retries={d.retryCount}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 font-mono num text-[11px] text-fg-tertiary">
                      <span>{d.eventKind}</span>
                      <span>{d.clientUa}</span>
                      <span>input_len={d.inputLen}</span>
                      {d.bodyBytes > 0 && <span>body={d.bodyBytes}B</span>}
                      {d.justCompacted && (
                        <span style={{ color: 'var(--warning-text)' }}>just_compacted=true</span>
                      )}
                      {d.errorKind && <span>kind={d.errorKind}</span>}
                    </div>
                  </div>
                ))}
                {diagnostics.length === 0 && (
                  <div className="py-6 text-center text-[12px] text-fg-tertiary">
                    {pick('暂无协议异常或自愈记录', 'No protocol sanitizer or breaker events')}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Rule Editor Modal */}
      {ruleModalOpen && (
        <div className="modal-backdrop p-4" onClick={() => setRuleModalOpen(false)}>
          <div className="modal-panel p-5 !max-w-[500px] w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15.5px] font-semibold text-fg">
                {editRuleId ? pick('编辑分流规则', 'Edit Routing Rule') : pick('新建分流规则', 'New Routing Rule')}
              </h3>
              <button onClick={() => setRuleModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <input
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder={pick('规则名称', 'Rule Name')}
                className="input-field"
              />
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={ruleIntent}
                  onChange={(e) => setRuleIntent(e.target.value as ProxyRoutingRule['matchIntent'])}
                  className="input-field"
                >
                  <option value="subagent">subagent</option>
                  <option value="compact">compact</option>
                  <option value="model-alias">model-alias</option>
                  <option value="fast">fast</option>
                  <option value="default">default</option>
                </select>
                <select
                  value={ruleTargetProvider}
                  onChange={(e) => setRuleTargetProvider(e.target.value)}
                  className="input-field"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <input
                value={ruleSource}
                onChange={(e) => setRuleSource(e.target.value)}
                placeholder={pick('源模型通配符（如 claude-sonnet-*）', 'Source pattern (e.g. claude-sonnet-*)')}
                className="input-field font-mono"
              />
              <input
                value={ruleTargetModel}
                onChange={(e) => setRuleTargetModel(e.target.value)}
                placeholder={pick('目标模型 ID', 'Target model ID')}
                className="input-field font-mono"
              />
              <input
                type="number"
                value={ruleSavings}
                onChange={(e) => setRuleSavings(Number(e.target.value))}
                placeholder={pick('预计节省百分比（如 70）', 'Estimated savings %')}
                className="input-field font-mono num"
              />
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setRuleModalOpen(false)} className="btn-ghost">
                {pick('取消', 'Cancel')}
              </button>
              <button onClick={handleSaveRule} className="btn-primary">
                {pick('保存规则', 'Save Rule')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Encrypted Bundle Migration Modal */}
      {migModalOpen && (
        <div className="modal-backdrop p-4" onClick={() => setMigModalOpen(false)}>
          <div className="modal-panel p-5 !max-w-[540px] w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15.5px] font-semibold text-fg">
                {pick('整包配置迁移（AES-256）', 'Encrypted Bundle Migration')}
              </h3>
              <button onClick={() => setMigModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <label className="flex items-center gap-2 text-[12.5px] text-fg-secondary">
                <input
                  type="checkbox"
                  checked={includeSecrets}
                  onChange={(e) => setIncludeSecrets(e.target.checked)}
                />
                <span>{pick('包含已加密的 API 密钥', 'Include encrypted API secrets')}</span>
              </label>
              {includeSecrets && (
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder={pick('设置导出加密口令', 'Encryption passphrase')}
                  className="input-field"
                />
              )}
              <button onClick={handleExportBundle} className="btn-primary">
                <Download size={14} />
                <span>{pick('导出备份文件 (.json)', 'Export Backup (.json)')}</span>
              </button>
              <hr style={{ borderColor: 'var(--border-subtle)' }} />
              <textarea
                rows={4}
                value={importJson}
                onChange={(e) => setImportJson(e.target.value)}
                placeholder={pick('粘贴备份 JSON 内容以恢复...', 'Paste backup JSON to restore...')}
                className="input-field font-mono text-[11.5px] !h-auto py-2"
              />
              <input
                type="password"
                value={importPass}
                onChange={(e) => setImportPass(e.target.value)}
                placeholder={pick('导入解密口令（如含密钥）', 'Decryption passphrase (if encrypted)')}
                className="input-field"
              />
              <button onClick={handleImportBundle} className="btn-secondary">
                <Upload size={14} />
                <span>{pick('导入并恢复配置', 'Import & Restore')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
