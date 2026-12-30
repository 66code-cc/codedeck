import React, { useEffect, useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  KeyRound,
  Play,
  Sparkles,
  ArrowRight,
  Monitor,
  Terminal,
  ShieldCheck,
} from 'lucide-react'
import { ipc, type AuthState, type CodexOwnershipStatus } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import { OfficialDownloadModal } from '@/components/OfficialDownloadModal'
import { CodexExternalGuardModal } from '@/components/CodexExternalGuardModal'
import type { NavTab } from '@/components/Sidebar'
import type { AppUpdateInfo, DetectedAgentStatus, ProviderConfig, ProxyStatus } from '@codedeck/shared/types'

interface QuickStartPageProps {
  auth: AuthState | null
  agents: DetectedAgentStatus[]
  agentsDetecting?: boolean
  providers: ProviderConfig[]
  activeProviderId?: string
  proxy?: ProxyStatus | null
  updateInfo: AppUpdateInfo | null
  updatingApp?: boolean
  updateProgress?: number | null
  onPerformUpdate?: () => void
  onNavigate: (tab: NavTab) => void
  onOpenLogin: () => void
  onLaunchCliInWorkspace: (agentId: string) => void
  onRefreshAll: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

// User request: Promote ChatGPT & Claude App directly into the default front row!
const TOP_TOOLS_IDS = ['chatgpt-app', 'claude-app', 'antigravity', 'codex', 'claude-code', 'dsh']

export const QuickStartPage: React.FC<QuickStartPageProps> = ({
  auth,
  agents,
  agentsDetecting = false,
  providers,
  activeProviderId,
  proxy,
  updateInfo,
  updatingApp = false,
  updateProgress = null,
  onPerformUpdate,
  onNavigate,
  onOpenLogin,
  onLaunchCliInWorkspace: _onLaunchCliInWorkspace,
  onRefreshAll,
  onToast,
}) => {
  const { pick } = useI18n()
  const usableProviders = useMemo(
    () => providers.filter((p) => p.enabled && Boolean(p.apiKeyMasked)),
    [providers],
  )
  const hasKey = Boolean(
    (auth?.loggedIn && auth?.selectedKeyId) ||
      usableProviders.some((p) => !p.isBuiltin66code) ||
      (auth?.loggedIn && usableProviders.some((p) => p.isBuiltin66code)),
  )

  const [step, setStep] = useState<1 | 2 | 3>(() => (hasKey || auth?.loggedIn ? 2 : 1))
  const [showCustomKeyForm, setShowCustomKeyForm] = useState(false)
  const [customBaseUrl, setCustomBaseUrl] = useState('https://api.66code.cc/v1')
  const [customApiKey, setCustomApiKey] = useState('')
  const [savingKey, setSavingKey] = useState(false)

  const [showAllTools, setShowAllTools] = useState(false)
  const [launchingId, setLaunchingId] = useState<string | null>(null)
  const [launchedToolName, setLaunchedToolName] = useState<string | null>(null)
  const [launchedConfigApplied, setLaunchedConfigApplied] = useState<boolean>(false)
  const [configWarningItem, setConfigWarningItem] = useState<{
    item: DetectedAgentStatus
    error: string
  } | null>(null)

  // Official Download modal state
  const [downloadTarget, setDownloadTarget] = useState<DetectedAgentStatus | null>(null)
  const [installingId, setInstallingId] = useState<string | null>(null)
  const [progressMap, setProgressMap] = useState<Record<string, number>>({})
  const [externalGuard, setExternalGuard] = useState<{
    item: DetectedAgentStatus
    status: CodexOwnershipStatus
  } | null>(null)
  const [cleaningGuard, setCleaningGuard] = useState(false)

  // Auto-advance from Step 1 -> Step 2 once key becomes ready
  useEffect(() => {
    if (hasKey && step === 1) {
      setStep(2)
    }
  }, [hasKey, step])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    void ipc
      .onAgentInstallProgress((ev) => {
        setProgressMap((prev) => ({ ...prev, [ev.agentId]: ev.percent }))
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      if (unlisten) unlisten()
    }
  }, [])

  const topFiveTools = useMemo(() => {
    return TOP_TOOLS_IDS.map((id) => agents.find((a) => a.adapter.id === id)).filter(
      (a): a is DetectedAgentStatus => Boolean(a),
    )
  }, [agents])

  const extraTools = useMemo(() => {
    const topSet = new Set(TOP_TOOLS_IDS)
    return agents
      .filter((a) => !topSet.has(a.adapter.id))
      .sort((a, b) => {
        const aGui = a.adapter.tier === 'tier2-gui' ? 0 : 1
        const bGui = b.adapter.tier === 'tier2-gui' ? 0 : 1
        return aGui - bGui
      })
  }, [agents])

  const visibleTools = showAllTools ? [...topFiveTools, ...extraTools] : topFiveTools

  const handleSaveCustomKey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customBaseUrl.trim() || !customApiKey.trim()) {
      onToast('请填写接口地址和 API Key', 'error')
      return
    }
    setSavingKey(true)
    try {
      const url = customBaseUrl.trim().replace(/\/$/, '')
      const isAnthropic = url.includes('anthropic') || customApiKey.trim().startsWith('sk-ant-')
      await ipc.saveProvider({
        id: 'custom-primary',
        name: '自定义接口',
        kind: isAnthropic ? 'anthropic' : 'openai',
        apiFormat: 'auto',
        baseUrl: url,
        apiKey: customApiKey.trim(),
        priority: 1,
      })
      setCustomApiKey('')
      setShowCustomKeyForm(false)
      await onRefreshAll()
      onToast('密钥已保存，请选择要使用的工具', 'success')
      setStep(2)
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSavingKey(false)
    }
  }

  const ensureActiveProviderId = async (): Promise<string | null> => {
    const preferred = activeProviderId
      ? usableProviders.find((p) => p.id === activeProviderId)
      : null
    const existing =
      preferred ||
      (auth?.loggedIn ? usableProviders.find((p) => p.id === '66code-official') : null) ||
      usableProviders[0] ||
      null
    if (existing) return existing.id

    // If user logged into 66code but hasn't bound a key yet, auto-pick or auto-create one on the fly!
    if (auth?.loggedIn) {
      try {
        const keys = await ipc.list66codeKeys()
        let picked = keys.find((k) => k.status === 'active' && k.key) || keys.find((k) => k.key)
        if (!picked) {
          const created = await ipc.create66codeKey({ name: 'CodeDeck 自动生成' })
          if (created?.id && created?.key) {
            picked = created
          }
        }
        if (picked?.key) {
          await ipc.selectActive66codeKey(picked.id, picked.key)
          await onRefreshAll()
          return '66code-official'
        }
      } catch {
        // fall through to warning banner
      }
    }
    return null
  }

  const handleOneClickLaunch = async (
    item: DetectedAgentStatus,
    skipConfigWrite = false,
    bypassExternalGuard = false,
  ) => {
    const needsAutoConfig = item.adapter.config.format !== 'none'
    const isCodexTool = item.adapter.id === 'codex' || item.adapter.id === 'chatgpt-app'

    // External-config protection: check BEFORE stopping running Codex or overwriting config!
    if (needsAutoConfig && !skipConfigWrite && isCodexTool && !bypassExternalGuard) {
      try {
        const ownership = await ipc.inspectCodexOwnership()
        if (ownership.ownership === 'external') {
          setExternalGuard({ item, status: ownership })
          return
        }
      } catch {
        // non-blocking
      }
    }

    setLaunchingId(item.adapter.id)
    setConfigWarningItem(null)
    try {
      let configApplied = false

      // 1. If the target AI tool is already running, stop it cleanly FIRST so it won't overwrite
      //    our newly written config on exit or hold SQLite locks, then auto-restart cleanly!
      let wasRunning = false
      try {
        wasRunning = await ipc.stopRunningAgent(item.adapter.id)
      } catch {
        wasRunning = false
      }

      if (needsAutoConfig && !skipConfigWrite) {
        const providerId = await ensureActiveProviderId()
        if (!providerId) {
          setConfigWarningItem({
            item,
            error: pick(
              '当前尚未绑定可用的 API Key，请先登录 66code 或填写自定义密钥后再一键配通启动。',
              'No active API Key bound yet. Sign in to 66code or add a custom key first.',
            ),
          })
          onToast(
            pick(
              '请先登录 66code 或填写 API Key，以便自动完成配置',
              'Please sign in or enter an API Key first',
            ),
            'error',
          )
          return
        }
        try {
          await ipc.applyAgentConfig({
            agentId: item.adapter.id,
            providerId,
            useLocalProxy: Boolean(proxy?.globalTakeoverEnabled),
          })
          configApplied = true
        } catch (cfgErr) {
          const errMsg = String(cfgErr)
          setConfigWarningItem({ item, error: errMsg })
          onToast(pick(`自动配置未完成：${errMsg}`, `Auto-config failed: ${errMsg}`), 'error')
          return
        }
      }

      await ipc.launchAgentApp(item.adapter.id, undefined, false)
      setLaunchedToolName(item.adapter.name)
      setLaunchedConfigApplied(configApplied)
      setStep(3)
      onToast(
        wasRunning
          ? configApplied
            ? pick(
                `检测到 ${item.adapter.name} 正在运行，已自动重启并重新加载最新 Key 配置`,
                `Detected running ${item.adapter.name}; restarted with fresh key config`,
              )
            : pick(
                `检测到 ${item.adapter.name} 正在运行，已自动重启`,
                `Restarted ${item.adapter.name}`,
              )
          : configApplied
            ? pick(
                `已自动写好 Key 配置并启动 ${item.adapter.name}`,
                `Configured key & launched ${item.adapter.name}`,
              )
            : pick(
                `已注入环境并启动 ${item.adapter.name}`,
                `Injected environment & launched ${item.adapter.name}`,
              ),
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setLaunchingId(null)
    }
  }

  const handleDirectInstall = async (agent: DetectedAgentStatus, useChinaMirror: boolean) => {
    setInstallingId(agent.adapter.id)
    try {
      const res = await ipc.installAgentOfficial(agent.adapter.id, useChinaMirror)
      if (res.startsWith('OPEN_URL:')) {
        await ipc.openExternal(res.replace('OPEN_URL:', ''))
        onToast(`已打开 ${agent.adapter.name} 官方下载页`, 'info')
      } else if (res === 'ALREADY_INSTALLED') {
        await onRefreshAll()
        setDownloadTarget(null)
        onToast(`检测到本机已安装 ${agent.adapter.name}（已是最新版）`, 'success')
      } else if (res.startsWith('DOWNLOADED:')) {
        onToast(`${agent.adapter.name} 官方安装包已下载并拉起安装向导`, 'success')
        setDownloadTarget(null)
      } else {
        onToast(`${agent.adapter.name} 官方版安装完成`, 'success')
        setDownloadTarget(null)
        await onRefreshAll()
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setInstallingId(null)
    }
  }

  const handleDownloadUpdate = async () => {
    if (onPerformUpdate) {
      onPerformUpdate()
      return
    }
    if (updateInfo) {
      await ipc.openExternal(updateInfo.releaseUrl)
    }
  }

  const stepItems: Array<{ num: 1 | 2 | 3; label: string; done: boolean }> = [
    { num: 1, label: pick('填写密钥', 'Connect Key'), done: hasKey },
    { num: 2, label: pick('选择工具', 'Pick Tool'), done: Boolean(launchedToolName) },
    { num: 3, label: pick('开始使用', 'Ready'), done: step === 3 },
  ]

  return (
    <div className="ambient-backdrop h-full overflow-y-auto px-6 py-7">
      <div className="relative z-10 max-w-[900px] mx-auto flex flex-col items-center">
        {/* Optional subtle update pill */}
        {updateInfo?.hasUpdate && (
          <div
            className="mb-4 px-3.5 py-2 rounded-full flex items-center gap-3 text-[12px] step-stage-enter"
            style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent-border)' }}
          >
            <Sparkles size={13} style={{ color: 'var(--brand)' }} />
            <span className="text-fg">发现新版本 v{updateInfo.latestVersion}</span>
            <button
              onClick={handleDownloadUpdate}
              disabled={updatingApp}
              className="font-medium cursor-pointer hover:underline num"
              style={{ color: 'var(--accent-text)' }}
            >
              {updatingApp
                ? updateProgress !== null && updateProgress >= 100
                  ? '静默安装中...'
                  : `下载中 ${updateProgress ?? 0}%`
                : '一键静默升级'}
            </button>
          </div>
        )}

        {/* Lightweight, slim 3-step pill stepper */}
        <nav
          aria-label="引导步骤"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full mb-10"
          style={{
            background: 'var(--bg-2)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {stepItems.map((s, idx) => {
            const active = step === s.num
            return (
              <React.Fragment key={s.num}>
                <button
                  type="button"
                  onClick={() => setStep(s.num)}
                  className="flex items-center gap-1.5 px-2.5 h-7 rounded-full text-[12px] font-medium cursor-pointer transition-all"
                  style={{
                    background: active ? 'var(--select-bg)' : 'transparent',
                    color: active
                      ? 'var(--accent-text)'
                      : s.done
                        ? 'var(--text-primary)'
                        : 'var(--text-tertiary)',
                  }}
                >
                  <span
                    className="w-4 h-4 rounded-full flex items-center justify-center text-[11px] font-mono num"
                    style={{
                      background: s.done
                        ? 'var(--success-soft)'
                        : active
                          ? 'var(--brand)'
                          : 'var(--bg-4)',
                      color: s.done
                        ? 'var(--success-text)'
                        : active
                          ? 'var(--text-on-accent)'
                          : 'var(--text-tertiary)',
                    }}
                  >
                    {s.done ? <Check size={10} /> : s.num}
                  </span>
                  <span>{s.label}</span>
                </button>
                {idx < stepItems.length - 1 && (
                  <span className="w-4 h-px" style={{ background: 'var(--border-default)' }} />
                )}
              </React.Fragment>
            )
          })}
        </nav>

        {/* ================= Dynamic Center Stage ================= */}
        {step === 1 && (
          <section key="stage-1" className="w-full max-w-[540px] flex flex-col items-center step-stage-enter">
            <h1 className="text-[26px] font-semibold tracking-tight text-fg text-center">
              {pick('先准备你的 API 密钥', 'Connect Your API Key First')}
            </h1>
            <p className="text-[13.5px] text-fg-secondary text-center mt-2">
              {pick(
                '选择一种方式接入，后续工具会自动配置好，不用再手改任何文件',
                'Choose one option below. CodeDeck configures your local tools automatically.',
              )}
            </p>

            <div className="mt-8 w-full grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <button
                type="button"
                onClick={onOpenLogin}
                className="surface-card card-lift p-5 text-left flex flex-col justify-between gap-4 cursor-pointer"
                style={{ borderColor: 'var(--accent-border)' }}
              >
                <div className="flex items-center justify-between">
                  <span
                    className="w-9 h-9 rounded-[10px] flex items-center justify-center"
                    style={{ background: 'var(--select-bg)', color: 'var(--brand)' }}
                  >
                    <Sparkles size={18} />
                  </span>
                  <span
                    className="badge-pill"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                  >
                    {pick('推荐', 'Recommended')}
                  </span>
                </div>
                <div>
                  <div className="text-[15px] font-semibold text-fg">
                    {pick('登录 66code 账号', 'Sign in to 66code')}
                  </div>
                  <div className="text-[12.5px] text-fg-secondary mt-1">
                    {pick('自动同步 Key、余额与全系主流模型', 'Auto-sync keys, balance & all flagship models')}
                  </div>
                </div>
                <div className="flex items-center gap-1 text-[12.5px] font-medium" style={{ color: 'var(--accent-text)' }}>
                  <span>{pick('立即登录', 'Sign In')}</span>
                  <ArrowRight size={13} />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setShowCustomKeyForm((v) => !v)}
                className="surface-card card-lift p-5 text-left flex flex-col justify-between gap-4 cursor-pointer"
              >
                <span
                  className="w-9 h-9 rounded-[10px] flex items-center justify-center"
                  style={{ background: 'var(--bg-3)', color: 'var(--text-primary)' }}
                >
                  <KeyRound size={18} />
                </span>
                <div>
                  <div className="text-[15px] font-semibold text-fg">
                    {pick('使用自定义 Key', 'Use Custom API Key')}
                  </div>
                  <div className="text-[12.5px] text-fg-secondary mt-1">
                    {pick('填入任意官方或第三方 Base URL + API Key', 'Enter any official or third-party Base URL + Key')}
                  </div>
                </div>
                <div className="flex items-center gap-1 text-[12.5px] font-medium text-fg-secondary">
                  <span>{pick('填写密钥', 'Enter Key')}</span>
                  <ArrowRight size={13} />
                </div>
              </button>
            </div>

            {showCustomKeyForm && (
              <form
                onSubmit={handleSaveCustomKey}
                className="mt-4 w-full surface-card p-5 flex flex-col gap-3 step-stage-enter"
              >
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">接口地址（Base URL）</label>
                  <input
                    value={customBaseUrl}
                    onChange={(e) => setCustomBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="input-field font-mono text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">API Key</label>
                  <input
                    type="password"
                    value={customApiKey}
                    onChange={(e) => setCustomApiKey(e.target.value)}
                    placeholder="sk-..."
                    autoFocus
                    className="input-field font-mono text-[12.5px]"
                  />
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11.5px] text-fg-tertiary flex items-center gap-1">
                    <ShieldCheck size={12} style={{ color: 'var(--success-text)' }} />
                    加密存于本机钥匙串
                  </span>
                  <button type="submit" disabled={savingKey} className="btn-primary">
                    <span>{savingKey ? '保存中...' : '保存并进入下一步'}</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              </form>
            )}
          </section>
        )}

        {step === 2 && (
          <section key="stage-2" className="w-full flex flex-col items-center step-stage-enter">
            <h1 className="text-[24px] font-semibold tracking-tight text-fg text-center">
              {pick('选择你想使用的 AI 工具', 'Choose Your AI Tool')}
            </h1>
            <p className="text-[13px] text-fg-secondary text-center mt-1.5">
              {pick(
                '本机已安装的工具可直接一键启动；未安装的提供官方正版渠道下载',
                'Launch installed tools in one click with auto-configured keys, or download official builds.',
              )}
            </p>

            {/* P1-4: Explicit non-silent warning banner if auto-config failed */}
            {configWarningItem && (
              <div
                className="mt-4 w-full px-4 py-3 rounded-[12px] flex flex-wrap items-center justify-between gap-3 text-[12.5px] step-stage-enter"
                style={{
                  background: 'var(--danger-soft)',
                  border: '1px solid var(--danger-border)',
                  color: 'var(--danger-text)',
                }}
              >
                <span>
                  <strong>{configWarningItem.item.adapter.name}</strong> 未写入密钥配置：{configWarningItem.error}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNavigate('account')}
                    className="btn-secondary !h-7 !px-2.5 text-[12px]"
                  >
                    去创建 / 选择 Key
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOneClickLaunch(configWarningItem.item, true)}
                    className="btn-ghost !h-7 !px-2.5 text-[12px]"
                  >
                    仅启动（沿用原配置）
                  </button>
                </div>
              </div>
            )}

            {/* 5 Flagship Cards -> Smoothly expands all 23 when toggled */}
            <div className="mt-7 w-full grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {visibleTools.map((item, idx) => {
                const isGui = item.adapter.tier === 'tier2-gui'
                const isLaunching = launchingId === item.adapter.id
                return (
                  <div
                    key={item.adapter.id}
                    className="surface-card card-lift stagger-card p-4 flex flex-col justify-between gap-4"
                    style={{ animationDelay: `${Math.min(idx, 8) * 35}ms` }}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-7 h-7 rounded-[8px] flex items-center justify-center shrink-0"
                            style={{
                              background: item.installed ? 'var(--select-bg)' : 'var(--bg-3)',
                              color: item.installed ? 'var(--brand)' : 'var(--text-secondary)',
                            }}
                          >
                            {isGui ? <Monitor size={14} /> : <Terminal size={14} />}
                          </span>
                          <span className="text-[14.5px] font-semibold text-fg truncate">
                            {item.adapter.name}
                          </span>
                        </div>
                        <span
                          className="badge-pill shrink-0"
                          style={{
                            background: item.installed
                              ? 'var(--success-soft)'
                              : agentsDetecting
                                ? 'var(--bg-3)'
                                : 'var(--neutral-soft)',
                            color: item.installed
                              ? 'var(--success-text)'
                              : 'var(--text-tertiary)',
                          }}
                        >
                          {item.installed
                            ? pick('已安装', 'Installed')
                            : agentsDetecting
                              ? pick('检测中...', 'Scanning...')
                              : pick('官方下载', 'Official')}
                        </span>
                      </div>
                      <p className="text-[12px] text-fg-secondary mt-2 line-clamp-2">
                        {item.adapter.description}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11.5px] text-fg-tertiary truncate flex items-center gap-1.5">
                        <span>{item.adapter.vendor}</span>
                        <span
                          className="text-[11px] px-1.5 py-0.5 rounded-[5px] shrink-0"
                          style={{
                            background:
                              item.adapter.config.format !== 'none'
                                ? 'var(--accent-soft)'
                                : 'var(--bg-3)',
                            color:
                              item.adapter.config.format !== 'none'
                                ? 'var(--accent-text)'
                                : 'var(--text-tertiary)',
                          }}
                        >
                          {item.adapter.config.format !== 'none'
                            ? pick('自动配 Key', 'Auto Key')
                            : pick('环境注入', 'Env Inject')}
                        </span>
                      </span>
                      {item.installed ? (
                        <button
                          type="button"
                          onClick={() => void handleOneClickLaunch(item)}
                          disabled={isLaunching}
                          className="btn-primary !h-8 !px-3.5 text-[12.5px] shrink-0"
                        >
                          <Play size={12} />
                          <span>
                            {isLaunching
                              ? item.adapter.config.format !== 'none'
                                ? pick('配通启动...', 'Launching...')
                                : pick('启动中...', 'Starting...')
                              : pick('一键启动', 'Launch')}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setDownloadTarget(item)}
                          className="btn-secondary !h-8 !px-3 text-[12.5px]"
                        >
                          <Download size={12} />
                          <span>{pick('官方下载', 'Download')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Bottom Expand All Button */}
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setShowAllTools((v) => !v)}
                className="btn-secondary !h-9 !px-4 rounded-full text-[12.5px]"
              >
                {showAllTools ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                <span>
                  {showAllTools
                    ? pick('收起列表', 'Show Less')
                    : pick(
                        `更多工具（含 Google Gemini、Grok Build、Cursor 等共 ${agents.length} 款）`,
                        `More Tools (${agents.length} total incl. Gemini, Grok Build, Cursor)`,
                      )}
                </span>
              </button>
            </div>
          </section>
        )}

        {step === 3 && (
          <section key="stage-3" className="w-full max-w-[480px] flex flex-col items-center text-center step-stage-enter">
            <div
              className="w-12 h-12 rounded-full flex items-center justify-center mb-4"
              style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
            >
              <Check size={24} />
            </div>
            <h1 className="text-[24px] font-semibold tracking-tight text-fg">
              {launchedToolName
                ? pick(`${launchedToolName} 已就绪`, `${launchedToolName} Ready`)
                : pick('一切准备就绪', 'All Set')}
            </h1>
            <p className="text-[13.5px] text-fg-secondary mt-2">
              {launchedConfigApplied
                ? pick(
                    '密钥与工具已经配通，你可以直接使用，或随时切换其它 AI 工具与广场技能',
                    'Your key is configured and the app is running. Switch tools or browse skills anytime.',
                  )
                : pick(
                    '已直接启动本地应用（沿用该工具原有配置），你可以随时切换其它 AI 工具或逛逛技能广场',
                    'Local app launched with its existing profile. Switch tools or browse the Plaza anytime.',
                  )}
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={() => setStep(2)} className="btn-secondary">
                <span>{pick('切换 / 启动其它工具', 'Launch Another Tool')}</span>
              </button>
              <button type="button" onClick={() => onNavigate('workspace')} className="btn-primary">
                <span>{pick('进入工作台', 'Open Workspace')}</span>
                <ArrowRight size={14} />
              </button>
              <button type="button" onClick={() => onNavigate('plaza')} className="btn-ghost">
                <span>{pick('逛逛技能广场', 'Browse Plaza')}</span>
              </button>
            </div>
          </section>
        )}
      </div>

      {/* Shared Official Download Dual-Option Modal */}
      <OfficialDownloadModal
        agent={downloadTarget}
        progressPct={downloadTarget ? progressMap[downloadTarget.adapter.id] : undefined}
        installing={Boolean(downloadTarget && installingId === downloadTarget.adapter.id)}
        onClose={() => setDownloadTarget(null)}
        onStartDirectInstall={handleDirectInstall}
        onToast={onToast}
      />

      <CodexExternalGuardModal
        status={externalGuard?.status ?? null}
        busy={cleaningGuard}
        onCancel={() => setExternalGuard(null)}
        onCleanResidualsOnly={async () => {
          setCleaningGuard(true)
          try {
            const res = await ipc.releaseCodexTakeover(true)
            onToast(res.summary, 'success')
            setExternalGuard(null)
          } catch (err) {
            onToast(String(err), 'error')
          } finally {
            setCleaningGuard(false)
          }
        }}
        onConfirmTakeover={() => {
          const pending = externalGuard?.item
          setExternalGuard(null)
          if (pending) {
            void handleOneClickLaunch(pending, false, true)
          }
        }}
      />
    </div>
  )
}
