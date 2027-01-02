import React, { useCallback, useEffect, useState } from 'react'
import { Sidebar, type NavTab } from '@/components/Sidebar'
import { CommandPalette } from '@/components/CommandPalette'
import { FeedbackModal } from '@/components/FeedbackModal'
import { RechargeModal } from '@/components/RechargeModal'
import { ProtocolIncidentBanner } from '@/components/ProtocolIncidentBanner'
import { LoginScreen } from '@/pages/LoginScreen'
import { QuickStartPage } from '@/pages/QuickStartPage'
import { WorkspacePage } from '@/pages/WorkspacePage'
import { AgentsPage } from '@/pages/AgentsPage'
import { RouterPage } from '@/pages/RouterPage'
import { PlazaPage } from '@/pages/PlazaPage'
import { SessionsPage } from '@/pages/SessionsPage'
import { AccountPage } from '@/pages/AccountPage'
import { SettingsPage } from '@/pages/SettingsPage'
import {
  clearLocalAuthSnapshot,
  DEFAULT_SYSTEM_PREFS,
  ipc,
  readLocalAuthSnapshot,
  readLocalCloudSpend,
  writeLocalAuthSnapshot,
  writeLocalCloudSpend,
  type AuthState,
  type ProtocolDiagnosticEvent,
  type SystemPreferences,
} from '@/lib/ipc'
import { INITIAL_BUILTIN_AGENTS } from '@/lib/builtinAdapters'
import { I18nProvider, type Locale } from '@/lib/i18n'
import type { AppUpdateInfo, DetectedAgentStatus, ProviderConfig, ProxyStatus } from '@codedeck/shared/types'

interface ToastItem {
  id: number
  msg: string
  tone: 'info' | 'success' | 'error'
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const hash = window.location.hash.replace('#', '') as NavTab
    return [
      'quickstart',
      'workspace',
      'agents',
      'router',
      'plaza',
      'sessions',
      'account',
      'settings',
    ].includes(hash)
      ? hash
      : 'quickstart'
  })
  const [collapsed, setCollapsed] = useState(false)
  const [prefs, setPrefs] = useState<SystemPreferences>(() => {
    const params = new URLSearchParams(window.location.search)
    const urlLang = params.get('lang')
    return {
      ...DEFAULT_SYSTEM_PREFS,
      themeMode: params.get('theme') === 'light' ? 'light' : 'dark',
      locale: urlLang === 'en' ? 'en' : 'zh',
    }
  })
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true,
  )
  const theme: 'dark' | 'light' =
    prefs.themeMode === 'system' ? (systemDark ? 'dark' : 'light') : prefs.themeMode
  const locale: Locale = prefs.locale
  const [cmdOpen, setCmdOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [rechargeOpen, setRechargeOpen] = useState(false)
  const [activeProviderId, setActiveProviderId] = useState<string>('66code-official')

  const [bootChecked, setBootChecked] = useState(false)
  const [forceLoginScreen, setForceLoginScreen] = useState(
    () => new URLSearchParams(window.location.search).get('screen') === 'login',
  )
  const [skippedLogin, setSkippedLogin] = useState(false)

  const [auth, setAuth] = useState<AuthState | null>(() => readLocalAuthSnapshot())
  const [proxy, setProxy] = useState<ProxyStatus | null>(null)
  const [cloudTodaySpend, setCloudTodaySpend] = useState<number | null>(() =>
    readLocalCloudSpend(),
  )
  const [agents, setAgents] = useState<DetectedAgentStatus[]>(INITIAL_BUILTIN_AGENTS)
  const [agentsDetecting, setAgentsDetecting] = useState(true)
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [protocolIncidents, setProtocolIncidents] = useState<ProtocolDiagnosticEvent[]>([])
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updatingApp, setUpdatingApp] = useState(false)
  const [updateProgress, setUpdateProgress] = useState<number | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [pendingHandoff, setPendingHandoff] = useState<{
    agentId: string
    projectPath: string
    prompt: string
    initialCommand?: string
  } | null>(null)

  const pushToast = useCallback((msg: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((prev) => [...prev.slice(-3), { id, msg, tone }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3600)
  }, [])

  const refreshAuth = useCallback(async () => {
    const st = await ipc.getAuthState()
    setAuth(st)
    if (st.loggedIn) {
      writeLocalAuthSnapshot(st)
      void ipc
        .get66codeUsageDashboard()
        .then((dash) => {
          if (!dash) return
          const raw =
            typeof dash.today_actual_cost === 'number'
              ? dash.today_actual_cost
              : typeof dash.today_cost === 'number'
                ? dash.today_cost
                : null
          if (raw !== null) {
            setCloudTodaySpend(raw)
            writeLocalCloudSpend(raw)
          }
        })
        .catch(() => {})
    } else {
      clearLocalAuthSnapshot()
      setCloudTodaySpend(null)
      if (st.authExpired) {
        pushToast('登录状态已过期，请重新登录', 'info')
      }
    }
  }, [pushToast])

  const refreshProxy = useCallback(async () => {
    setProxy(await ipc.getProxyStatus())
  }, [])

  const refreshProtocolIncidents = useCallback(async () => {
    try {
      const list = await ipc.listProtocolDiagnostics(10, true)
      setProtocolIncidents(list)
    } catch {
      // ignore in preview
    }
  }, [])

  const handleRepairProtocolHistory = useCallback(
    async (_incidentId: string) => {
      try {
        const rep = await ipc.repairCodexSessionHistory()
        await refreshProtocolIncidents()
        await refreshProxy()
        if (rep.repairedFiles > 0) {
          pushToast(
            `已备份并修复 ${rep.repairedFiles} 个异常会话（转换 ${rep.convertedInjections} 项注入、清理 ${rep.removedOrphans} 项孤儿输出），现在可以重试`,
            'success',
          )
        } else {
          pushToast('已清除重试熔断标记，本地会话未发现更多孤儿输出，可直接重试', 'success')
        }
      } catch (err) {
        pushToast(`清理异常历史失败：${String(err)}`, 'error')
      }
    },
    [refreshProtocolIncidents, refreshProxy, pushToast],
  )

  const handleStartCleanSession = useCallback(
    async (_incidentId: string) => {
      try {
        const handoff = await ipc.buildCleanSessionHandoff()
        await refreshProtocolIncidents()
        setPendingHandoff({
          agentId: 'codex',
          projectPath: '',
          prompt: handoff.summaryPrompt,
        })
        setActiveTab('workspace')
        pushToast('已保留纯净对话摘要并准备新会话（已剔除异常协议项）', 'success')
      } catch (err) {
        pushToast(`提取摘要失败：${String(err)}`, 'error')
      }
    },
    [refreshProtocolIncidents, pushToast],
  )

  const handleDismissProtocolIncident = useCallback(
    async (incidentId: string) => {
      try {
        await ipc.resolveProtocolIncident(incidentId)
        await refreshProtocolIncidents()
      } catch {
        // ignore
      }
    },
    [refreshProtocolIncidents],
  )

  const refreshAgents = useCallback(async (forceRefresh = false) => {
    try {
      const detected = await ipc.detectAgents(forceRefresh)
      if (detected.length > 0) {
        setAgents(detected)
      }
    } finally {
      setAgentsDetecting(false)
    }
  }, [])

  const refreshProviders = useCallback(async () => {
    const [list, activeId] = await Promise.all([
      ipc.listProviders(),
      ipc.getActiveProvider().catch(() => '66code-official'),
    ])
    setProviders(list)
    setActiveProviderId(activeId)
  }, [])

  const handleSelectActiveProvider = useCallback(
    async (providerId: string) => {
      const next = await ipc.setActiveProvider(providerId)
      setActiveProviderId(next)
      await refreshProviders()
    },
    [refreshProviders],
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    if (prefs.accentPreset === 'cobalt') {
      document.documentElement.removeAttribute('data-accent')
    } else {
      document.documentElement.setAttribute('data-accent', prefs.accentPreset)
    }
  }, [prefs.accentPreset])

  useEffect(() => {
    if (prefs.uiScale === 'default') {
      document.documentElement.removeAttribute('data-scale')
    } else {
      document.documentElement.setAttribute('data-scale', prefs.uiScale)
    }
  }, [prefs.uiScale])

  const updateSystemPrefs = useCallback(
    async (patch: Partial<SystemPreferences>) => {
      const next: SystemPreferences = { ...prefs, ...patch }
      setPrefs(next)
      try {
        const saved = await ipc.saveSystemPreferences(next)
        setPrefs(saved)
      } catch (err) {
        pushToast(`保存设置失败：${String(err)}`, 'error')
      }
    },
    [prefs, pushToast],
  )

  const toggleThemeQuick = useCallback(() => {
    const nextMode = theme === 'dark' ? 'light' : 'dark'
    void updateSystemPrefs({ themeMode: nextMode })
  }, [theme, updateSystemPrefs])

  const toggleLocaleQuick = useCallback(() => {
    const nextLocale = locale === 'zh' ? 'en' : 'zh'
    void updateSystemPrefs({ locale: nextLocale })
  }, [locale, updateSystemPrefs])

  useEffect(() => {
    window.location.hash = activeTab
  }, [activeTab])

  useEffect(() => {
    // Fast boot: load preferences + lightweight local state immediately; detect agents in parallel!
    let autoCheck = true
    void ipc
      .getSystemPreferences()
      .then((loaded) => {
        const params = new URLSearchParams(window.location.search)
        const urlTheme = params.get('theme')
        const urlLang = params.get('lang')
        let effective =
          urlTheme === 'light' || urlTheme === 'dark'
            ? { ...loaded, themeMode: urlTheme as 'light' | 'dark' }
            : loaded
        if (urlLang === 'en' || urlLang === 'zh') {
          effective = { ...effective, locale: urlLang }
        }
        autoCheck = effective.autoCheckUpdates
        setPrefs(effective)
      })
      .catch(() => {})
    // Instant boot (<10ms): hydrate cached auth snapshot from SQLite/Keychain with zero network blocking,
    // then silently revalidate `/auth/me` (with auto-refresh) in the background!
    const cachedAuthPromise = ipc
      .getCachedAuthState()
      .then((snap) => {
        setAuth((prev) => {
          // Never overwrite a fresher live `/auth/me` result that already resolved
          if (prev && prev.cached === false) return prev
          return snap
        })
        if (snap.loggedIn) {
          writeLocalAuthSnapshot(snap)
        } else {
          clearLocalAuthSnapshot()
          setCloudTodaySpend(null)
        }
      })
      .catch(() => {})

    void Promise.all([cachedAuthPromise, refreshProxy(), refreshProviders(), refreshProtocolIncidents()]).finally(() => {
      setBootChecked(true)
    })
    void refreshAuth().catch(() => {})
    void refreshAgents(false).catch(() => {})
    const updateTimer = setTimeout(() => {
      if (autoCheck) {
        void ipc.checkAppUpdate().then(setUpdateInfo).catch(() => {})
      }
    }, 1500)
    return () => {
      clearTimeout(updateTimer)
    }
  }, [refreshAuth, refreshProxy, refreshAgents, refreshProviders])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<ProtocolDiagnosticEvent>('protocol:incident', () => {
        void refreshProtocolIncidents()
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      if (unlisten) unlisten()
    }
  }, [refreshProtocolIncidents])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<{ percent: number; done: boolean }>('updater:progress', (ev) => {
        setUpdateProgress(ev.percent)
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      if (unlisten) unlisten()
    }
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    void ipc
      .listenEvent<{ ts: number }>('proxy:usage-updated', () => {
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          void refreshProxy()
        }, 300)
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      if (unlisten) unlisten()
    }
  }, [refreshProxy])

  const handleCheckUpdate = useCallback(async () => {
    if (checkingUpdate) return
    setCheckingUpdate(true)
    try {
      const info = await ipc.checkAppUpdate()
      setUpdateInfo(info)
      if (info.hasUpdate) {
        pushToast(`发现新版本 v${info.latestVersion}，点击侧边栏按钮即可一键静默升级`, 'info')
      } else {
        pushToast(`当前已是最新版本 v${info.currentVersion}`, 'success')
      }
    } catch (err) {
      pushToast(`检查更新失败：${String(err)}`, 'error')
    } finally {
      setCheckingUpdate(false)
    }
  }, [checkingUpdate, pushToast])

  const handlePerformUpdate = useCallback(async () => {
    if (updatingApp) return
    let target = updateInfo
    if (!target || !target.assetUrl || !target.assetName) {
      try {
        const fresh = await ipc.checkAppUpdate()
        setUpdateInfo(fresh)
        target = fresh
      } catch (err) {
        pushToast(`获取最新更新包地址失败：${String(err)}`, 'error')
        return
      }
    }
    if (!target || !target.hasUpdate) {
      pushToast(`当前已是最新版本 v${target?.currentVersion || '0.1.21'}`, 'success')
      return
    }
    if (target.assetUrl && target.assetName) {
      setUpdatingApp(true)
      setUpdateProgress(0)
      try {
        const res = await ipc.downloadInstallUpdate(target.assetUrl, target.assetName)
        if (res.startsWith('SILENT_UPGRADE:')) {
          pushToast(`v${target.latestVersion} 下载完成，正在静默升级并自动重启...`, 'success')
        } else {
          pushToast(`v${target.latestVersion} 安装包已下载并拉起`, 'success')
        }
      } catch (err) {
        pushToast(`更新失败：${String(err)}`, 'error')
        setUpdatingApp(false)
        setUpdateProgress(null)
      }
    } else {
      await ipc.openExternal(target.releaseUrl)
    }
  }, [updateInfo, updatingApp, pushToast])

  // P1-3: React immediately when background desktop OAuth completes or window regains focus after browser login
  useEffect(() => {
    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<{ ok: boolean; provider: string; error?: string }>('auth:oauth-complete', async (ev) => {
        if (ev.ok) {
          try {
            const keys = await ipc.list66codeKeys()
            const active = keys.find((k) => k.status === 'active') || keys[0]
            if (active?.key) {
              await ipc.selectActive66codeKey(active.id, active.key)
            }
          } catch {
            // user may have 0 keys yet
          }
          await Promise.all([refreshAuth(), refreshProviders(), refreshAgents()])
          setForceLoginScreen(false)
          setSkippedLogin(false)
          pushToast('第三方授权登录成功，欢迎回到 CodeDeck', 'success')
        } else if (ev.error) {
          pushToast(ev.error, 'error')
        }
      })
      .then((fn) => {
        unlisten = fn
      })

    let lastFocusCheck = 0
    const onWindowFocus = () => {
      if (!auth?.loggedIn && Date.now() - lastFocusCheck > 15000) {
        lastFocusCheck = Date.now()
        void Promise.all([refreshAuth(), refreshProviders()])
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !auth?.loggedIn && Date.now() - lastFocusCheck > 15000) {
        lastFocusCheck = Date.now()
        void Promise.all([refreshAuth(), refreshProviders()])
      }
    }
    const onAuthUpdated = () => {
      void Promise.all([refreshAuth(), refreshProviders()])
    }
    window.addEventListener('codedeck:auth-updated', onAuthUpdated)
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (unlisten) unlisten()
      window.removeEventListener('codedeck:auth-updated', onAuthUpdated)
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [auth?.loggedIn, refreshAuth, refreshProviders, refreshAgents, pushToast])

  useEffect(() => {
    if (auth?.keychainFallbackWarning) {
      pushToast('系统钥匙串不可用，当前凭据已降级存于本机受限文件（~/.codedeck/.secrets.json）', 'info')
    }
  }, [auth?.keychainFallbackWarning, pushToast])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdOpen((v) => !v)
      } else if (e.key === 'Escape') {
        setCmdOpen(false)
        setFeedbackOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Support programmatic switching for deterministic render audit screenshots
  useEffect(() => {
    const w = window as unknown as {
      __codedeckAudit?: {
        setTab: (t: NavTab) => void
        setTheme: (th: 'dark' | 'light') => void
      }
    }
    w.__codedeckAudit = {
      setTab: (t) => setActiveTab(t),
      setTheme: (th) => setPrefs((p) => ({ ...p, themeMode: th })),
    }
  }, [])

  // P0-1: NEVER let a stale 66code-official row bypass LoginScreen once loggedIn is false!
  const hasAnyCredential = Boolean(
    auth?.loggedIn ||
      providers.some((p) => !p.isBuiltin66code && p.enabled && Boolean(p.apiKeyMasked)),
  )

  const showLoginGate = forceLoginScreen || (bootChecked && !hasAnyCredential && !skippedLogin)

  const handleLaunchCliInWorkspace = useCallback((agentId: string) => {
    setPendingHandoff({
      agentId,
      projectPath: '',
      prompt: '',
    })
    setActiveTab('workspace')
  }, [])

  const toastPortal = (
    <div
      className="fixed bottom-4 right-4 flex flex-col gap-2 pointer-events-none"
      style={{ zIndex: 'var(--z-toast)' }}
    >
      {toasts.map((item) => (
        <div
          key={item.id}
          className="pointer-events-auto px-3.5 py-2.5 rounded-[10px] text-[12.5px] font-medium shadow-pop"
          style={{
            background: 'var(--bg-overlay)',
            border: `1px solid ${
              item.tone === 'error'
                ? 'var(--danger-border)'
                : item.tone === 'success'
                  ? 'var(--success-border)'
                  : 'var(--border-strong)'
            }`,
            color:
              item.tone === 'error'
                ? 'var(--danger-text)'
                : item.tone === 'success'
                  ? 'var(--success-text)'
                  : 'var(--text-primary)',
          }}
        >
          {item.msg}
        </div>
      ))}
    </div>
  )

  if (showLoginGate) {
    return (
      <I18nProvider locale={locale}>
        <LoginScreen
          theme={theme}
          onToggleTheme={toggleThemeQuick}
          onOpenFeedback={() => setFeedbackOpen(true)}
          onComplete={async (loginUser) => {
            if (loginUser) {
              const nextAuth: AuthState = {
                loggedIn: true,
                user: loginUser,
                apiBase: auth?.apiBase || 'https://api.66code.cc',
                webBase: auth?.webBase || 'https://www.66code.cc',
                selectedKeyId: auth?.selectedKeyId ?? null,
                keychainFallbackWarning: auth?.keychainFallbackWarning,
                cached: false,
                authExpired: false,
              }
              setAuth(nextAuth)
              writeLocalAuthSnapshot(nextAuth)
              void refreshProviders()
              // Skip redundant /auth/me & expensive agent re-scan on login for instant transition!
              setForceLoginScreen(false)
              setSkippedLogin(false)
              setActiveTab('quickstart')
              void refreshAuth()
              return
            }
            await Promise.all([refreshAuth(), refreshProviders()])
            setForceLoginScreen(false)
            setSkippedLogin(false)
            setActiveTab('quickstart')
          }}
          onSkip={() => {
            setForceLoginScreen(false)
            setSkippedLogin(true)
          }}
          onToast={pushToast}
        />
        <FeedbackModal
          open={feedbackOpen}
          currentPage="login"
          auth={auth}
          onClose={() => setFeedbackOpen(false)}
          onToast={pushToast}
        />
        {toastPortal}
      </I18nProvider>
    )
  }

  return (
    <I18nProvider locale={locale}>
      <div className="h-full w-full flex overflow-hidden bg-surface-0 text-fg">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
          theme={theme}
          onToggleTheme={toggleThemeQuick}
          locale={locale}
          onToggleLocale={toggleLocaleQuick}
          auth={auth}
          proxy={proxy}
          todaySpendYuan={
            auth?.loggedIn && cloudTodaySpend !== null
              ? Math.max(cloudTodaySpend, proxy?.todaySpendYuan ?? 0)
              : proxy?.todaySpendYuan
          }
          updateInfo={updateInfo}
          checkingUpdate={checkingUpdate}
          updatingApp={updatingApp}
          updateProgress={updateProgress}
          onCheckUpdate={handleCheckUpdate}
          onPerformUpdate={handlePerformUpdate}
          onOpenCommand={() => setCmdOpen(true)}
          onOpenFeedback={() => setFeedbackOpen(true)}
          onOpenRecharge={() => setRechargeOpen(true)}
        />

        <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
          {protocolIncidents.length > 0 && (
            <div className="px-5 pt-3.5 shrink-0">
              <ProtocolIncidentBanner
                incidents={protocolIncidents}
                onRepairAndRetry={handleRepairProtocolHistory}
                onStartCleanSession={handleStartCleanSession}
                onDismiss={handleDismissProtocolIncident}
              />
            </div>
          )}
          <div className="flex-1 min-h-0 overflow-hidden">
          {activeTab === 'quickstart' && (
            <QuickStartPage
              auth={auth}
              agents={agents}
              agentsDetecting={agentsDetecting}
              providers={providers}
              activeProviderId={activeProviderId}
              proxy={proxy}
              updateInfo={updateInfo}
              updatingApp={updatingApp}
              updateProgress={updateProgress}
              onPerformUpdate={handlePerformUpdate}
              onNavigate={setActiveTab}
              onOpenLogin={() => setForceLoginScreen(true)}
              onLaunchCliInWorkspace={handleLaunchCliInWorkspace}
              onRefreshAll={async () => {
                await Promise.all([refreshAuth(), refreshProxy(), refreshAgents(true), refreshProviders()])
              }}
              onToast={pushToast}
            />
          )}
          {activeTab === 'workspace' && (
            <WorkspacePage
              auth={auth}
              agents={agents}
              providers={providers}
              pendingHandoff={pendingHandoff}
              onConsumeHandoff={() => setPendingHandoff(null)}
              onToast={pushToast}
            />
          )}
          {activeTab === 'agents' && (
            <AgentsPage
              auth={auth}
              agents={agents}
              providers={providers}
              activeProviderId={activeProviderId}
              proxy={proxy}
              onLaunchCliInWorkspace={handleLaunchCliInWorkspace}
              onRefreshAgents={() => refreshAgents(true)}
              onToast={pushToast}
            />
          )}
          {activeTab === 'router' && (
            <RouterPage
              auth={auth}
              proxy={proxy}
              providers={providers}
              onRefreshProxy={refreshProxy}
              onSyncCloudTodaySpend={setCloudTodaySpend}
              onToast={pushToast}
            />
          )}
          {activeTab === 'plaza' && (
            <PlazaPage
              auth={auth}
              agents={agents}
              onOpenLogin={() => setForceLoginScreen(true)}
              onToast={pushToast}
            />
          )}
          {activeTab === 'sessions' && (
            <SessionsPage
              agents={agents}
              onLaunchHandoff={(handoff) => {
                setPendingHandoff(handoff)
                setActiveTab('workspace')
              }}
              onToast={pushToast}
            />
          )}
          {activeTab === 'account' && (
            <AccountPage
              auth={auth}
              providers={providers}
              activeProviderId={activeProviderId}
              onOpenLogin={() => setForceLoginScreen(true)}
              onOpenRecharge={() => setRechargeOpen(true)}
              onSelectActiveProvider={handleSelectActiveProvider}
              onRefreshAuth={refreshAuth}
              onRefreshProviders={refreshProviders}
              onToast={pushToast}
            />
          )}
          {activeTab === 'settings' && (
            <SettingsPage
              prefs={prefs}
              updateInfo={updateInfo}
              checkingUpdate={checkingUpdate}
              updatingApp={updatingApp}
              updateProgress={updateProgress}
              onUpdatePrefs={updateSystemPrefs}
              onCheckUpdate={handleCheckUpdate}
              onPerformUpdate={handlePerformUpdate}
              onRescanAgents={() => refreshAgents(true)}
              onOpenFeedback={() => setFeedbackOpen(true)}
              onToast={pushToast}
            />
          )}
          </div>
        </main>

        <CommandPalette
          open={cmdOpen}
          onClose={() => setCmdOpen(false)}
          onNavigate={setActiveTab}
          onToggleTheme={toggleThemeQuick}
          theme={theme}
        />

        <FeedbackModal
          open={feedbackOpen}
          currentPage={activeTab}
          auth={auth}
          onClose={() => setFeedbackOpen(false)}
          onToast={pushToast}
        />

        <RechargeModal
          open={rechargeOpen}
          auth={auth}
          onClose={() => setRechargeOpen(false)}
          onRefreshAuth={refreshAuth}
          onOpenLogin={() => setForceLoginScreen(true)}
          onToast={pushToast}
        />

        {toastPortal}
      </div>
    </I18nProvider>
  )
}
