import React, { useCallback, useEffect, useState } from 'react'
import { Sidebar, type NavTab } from '@/components/Sidebar'
import { CommandPalette } from '@/components/CommandPalette'
import { FeedbackModal } from '@/components/FeedbackModal'
import { LoginScreen } from '@/pages/LoginScreen'
import { QuickStartPage } from '@/pages/QuickStartPage'
import { WorkspacePage } from '@/pages/WorkspacePage'
import { AgentsPage } from '@/pages/AgentsPage'
import { RouterPage } from '@/pages/RouterPage'
import { PlazaPage } from '@/pages/PlazaPage'
import { SessionsPage } from '@/pages/SessionsPage'
import { AccountPage } from '@/pages/AccountPage'
import { ipc, type AuthState } from '@/lib/ipc'
import type { Locale } from '@/lib/i18n'
import type { AppUpdateInfo, DetectedAgentStatus, ProviderConfig, ProxyStatus } from '@codedeck/shared/types'

interface ToastItem {
  id: number
  msg: string
  tone: 'info' | 'success' | 'error'
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const hash = window.location.hash.replace('#', '') as NavTab
    return ['quickstart', 'workspace', 'agents', 'router', 'plaza', 'sessions', 'account'].includes(hash)
      ? hash
      : 'quickstart'
  })
  const [collapsed, setCollapsed] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    new URLSearchParams(window.location.search).get('theme') === 'light' ? 'light' : 'dark',
  )
  const [locale, setLocale] = useState<Locale>('zh')
  const [cmdOpen, setCmdOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  const [bootChecked, setBootChecked] = useState(false)
  const [forceLoginScreen, setForceLoginScreen] = useState(
    () => new URLSearchParams(window.location.search).get('screen') === 'login',
  )
  const [skippedLogin, setSkippedLogin] = useState(false)

  const [auth, setAuth] = useState<AuthState | null>(null)
  const [proxy, setProxy] = useState<ProxyStatus | null>(null)
  const [agents, setAgents] = useState<DetectedAgentStatus[]>([])
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null)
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
    setAuth(await ipc.getAuthState())
  }, [])

  const refreshProxy = useCallback(async () => {
    setProxy(await ipc.getProxyStatus())
  }, [])

  const refreshAgents = useCallback(async () => {
    setAgents(await ipc.detectAgents())
  }, [])

  const refreshProviders = useCallback(async () => {
    setProviders(await ipc.listProviders())
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    window.location.hash = activeTab
  }, [activeTab])

  useEffect(() => {
    void Promise.all([refreshAuth(), refreshProxy(), refreshAgents(), refreshProviders()]).finally(() => {
      setBootChecked(true)
    })
    void ipc.checkAppUpdate().then(setUpdateInfo).catch(() => {})
  }, [refreshAuth, refreshProxy, refreshAgents, refreshProviders])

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

    const onWindowFocus = () => {
      if (!auth?.loggedIn) {
        void Promise.all([refreshAuth(), refreshProviders()])
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !auth?.loggedIn) {
        void Promise.all([refreshAuth(), refreshProviders()])
      }
    }
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (unlisten) unlisten()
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
      setTheme: (th) => setTheme(th),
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
      <>
        <LoginScreen
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onOpenFeedback={() => setFeedbackOpen(true)}
          onComplete={async () => {
            await Promise.all([refreshAuth(), refreshProviders(), refreshAgents()])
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
      </>
    )
  }

  return (
    <div className="h-full w-full flex overflow-hidden bg-surface-0 text-fg">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        locale={locale}
        onToggleLocale={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}
        auth={auth}
        proxy={proxy}
        updateInfo={updateInfo}
        onOpenCommand={() => setCmdOpen(true)}
        onOpenFeedback={() => setFeedbackOpen(true)}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden">
        {activeTab === 'quickstart' && (
          <QuickStartPage
            auth={auth}
            agents={agents}
            providers={providers}
            updateInfo={updateInfo}
            onNavigate={setActiveTab}
            onOpenLogin={() => setForceLoginScreen(true)}
            onLaunchCliInWorkspace={handleLaunchCliInWorkspace}
            onRefreshAll={async () => {
              await Promise.all([refreshAuth(), refreshProxy(), refreshAgents(), refreshProviders()])
            }}
            onToast={pushToast}
          />
        )}
        {activeTab === 'workspace' && (
          <WorkspacePage
            agents={agents}
            providers={providers}
            pendingHandoff={pendingHandoff}
            onConsumeHandoff={() => setPendingHandoff(null)}
            onToast={pushToast}
          />
        )}
        {activeTab === 'agents' && (
          <AgentsPage
            agents={agents}
            providers={providers}
            onLaunchCliInWorkspace={handleLaunchCliInWorkspace}
            onRefreshAgents={refreshAgents}
            onToast={pushToast}
          />
        )}
        {activeTab === 'router' && (
          <RouterPage
            proxy={proxy}
            providers={providers}
            onRefreshProxy={refreshProxy}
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
            onOpenLogin={() => setForceLoginScreen(true)}
            onRefreshAuth={refreshAuth}
            onRefreshProviders={refreshProviders}
            onToast={pushToast}
          />
        )}
      </main>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        onNavigate={setActiveTab}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        theme={theme}
      />

      <FeedbackModal
        open={feedbackOpen}
        currentPage={activeTab}
        auth={auth}
        onClose={() => setFeedbackOpen(false)}
        onToast={pushToast}
      />

      {toastPortal}
    </div>
  )
}
