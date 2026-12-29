import React from 'react'
import {
  Sparkles,
  Terminal,
  Bot,
  Route,
  Store,
  Archive,
  Wallet,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Moon,
  Search,
  Languages,
  ShieldCheck,
  MessageSquareWarning,
  ArrowUpCircle,
  Loader2,
  Settings,
  RefreshCw,
  Plus,
} from 'lucide-react'
import { BrandMark } from './BrandMark'
import { t, type Locale } from '@/lib/i18n'
import type { AuthState } from '@/lib/ipc'
import type { AppUpdateInfo, ProxyStatus } from '@codedeck/shared/types'

export type NavTab =
  | 'quickstart'
  | 'workspace'
  | 'agents'
  | 'router'
  | 'plaza'
  | 'sessions'
  | 'account'
  | 'settings'

interface SidebarProps {
  activeTab: NavTab
  onSelectTab: (tab: NavTab) => void
  collapsed: boolean
  onToggleCollapse: () => void
  theme: 'dark' | 'light'
  onToggleTheme: () => void
  locale: Locale
  onToggleLocale: () => void
  auth: AuthState | null
  proxy: ProxyStatus | null
  todaySpendYuan?: number
  updateInfo?: AppUpdateInfo | null
  checkingUpdate?: boolean
  updatingApp?: boolean
  updateProgress?: number | null
  onCheckUpdate?: () => void
  onPerformUpdate?: () => void
  onOpenCommand: () => void
  onOpenFeedback: () => void
  onOpenRecharge: () => void
}

const NAV_ITEMS: Array<{ id: NavTab; icon: React.FC<{ size?: number }>; labelKey: Parameters<typeof t>[1] }> = [
  { id: 'quickstart', icon: Sparkles, labelKey: 'navQuickStart' },
  { id: 'agents', icon: Bot, labelKey: 'navAgents' },
  { id: 'workspace', icon: Terminal, labelKey: 'navWorkspace' },
  { id: 'router', icon: Route, labelKey: 'navRouter' },
  { id: 'plaza', icon: Store, labelKey: 'navPlaza' },
  { id: 'sessions', icon: Archive, labelKey: 'navSessions' },
  { id: 'account', icon: Wallet, labelKey: 'navAccount' },
  { id: 'settings', icon: Settings, labelKey: 'navSettings' },
]

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  collapsed,
  onToggleCollapse,
  theme,
  onToggleTheme,
  locale,
  onToggleLocale,
  auth,
  proxy,
  todaySpendYuan,
  updateInfo,
  checkingUpdate,
  updatingApp,
  updateProgress,
  onCheckUpdate,
  onPerformUpdate,
  onOpenCommand,
  onOpenFeedback,
  onOpenRecharge,
}) => {
  const appVer = updateInfo?.currentVersion || '0.1.15'
  return (
    <aside
      style={{
        width: collapsed ? '68px' : '244px',
        background: 'var(--bg-1)',
        borderRight: '1px solid var(--border-subtle)',
        transition: 'width var(--dur-smooth) var(--ease-silk)',
      }}
      className="h-full flex flex-col shrink-0 select-none"
    >
      {/* Top brand bar */}
      <div
        className="flex items-center justify-between px-3.5"
        style={{ height: '56px', borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="relative shrink-0">
            <BrandMark size={26} />
            {collapsed && updateInfo?.hasUpdate && (
              <span
                className="update-breathe-dot absolute -top-0.5 -right-0.5"
                title={
                  locale === 'zh'
                    ? `有新版本 v${updateInfo.latestVersion} 可更新`
                    : `Update v${updateInfo.latestVersion} available`
                }
              />
            )}
          </div>
          {!collapsed && (
            <div className="flex flex-col leading-tight truncate">
              <span className="text-[14px] font-semibold tracking-tight text-fg flex items-center gap-1.5">
                CodeDeck
                <button
                  type="button"
                  onClick={() => (updateInfo?.hasUpdate ? onPerformUpdate?.() : onCheckUpdate?.())}
                  disabled={checkingUpdate || updatingApp}
                  title={
                    updateInfo?.hasUpdate
                      ? locale === 'zh'
                        ? `发现新版本 v${updateInfo.latestVersion}，点击立即更新`
                        : `New version v${updateInfo.latestVersion} available — click to update`
                      : locale === 'zh'
                        ? '点击检查更新'
                        : 'Check for updates'
                  }
                  className="font-mono text-[11px] font-normal transition-colors cursor-pointer inline-flex items-center gap-1.5 px-1.5 py-0.5 -ml-0.5 rounded-[5px] hover:bg-[var(--bg-2)]"
                  style={{
                    color: updateInfo?.hasUpdate ? 'var(--accent-text)' : 'var(--text-tertiary)',
                  }}
                >
                  {checkingUpdate || updatingApp ? (
                    <Loader2 size={10} className="animate-spin" />
                  ) : null}
                  <span className="num">v{appVer}</span>
                  {updateInfo?.hasUpdate && !updatingApp && (
                    <span
                      className="update-breathe-dot"
                      aria-label={locale === 'zh' ? '有新版本可更新' : 'Update available'}
                    />
                  )}
                </button>
              </span>
              <span className="text-[11px] text-fg-tertiary">by 66code</span>
            </div>
          )}
        </div>
        <button
          onClick={onToggleCollapse}
          className="btn-ghost !h-7 !w-7 !p-0"
          title={collapsed ? t(locale, 'expandSidebar') : t(locale, 'collapseSidebar')}
        >
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
      </div>

      {/* Quick command search */}
      <div className="px-3 pt-3 pb-1">
        <button
          onClick={onOpenCommand}
          className="w-full flex items-center justify-between px-2.5 h-8 rounded-[8px] text-[12px] text-fg-tertiary transition-colors cursor-pointer"
          style={{
            background: 'var(--bg-2)',
            border: '1px solid var(--border-default)',
          }}
        >
          <span className="flex items-center gap-2 truncate">
            <Search size={13} />
            {!collapsed && <span>{t(locale, 'quickCommand')}</span>}
          </span>
          {!collapsed && (
            <kbd
              className="font-mono text-[11px] px-1.5 py-0.5 rounded-[4px]"
              style={{ background: 'var(--bg-4)', color: 'var(--text-secondary)' }}
            >
              Ctrl K
            </kbd>
          )}
        </button>
      </div>

      {/* Primary navigation */}
      <nav className="flex-1 px-2.5 py-2 flex flex-col gap-0.5 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const active = activeTab === item.id
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              title={t(locale, item.labelKey)}
              className="w-full flex items-center gap-2.5 h-9 px-2.5 rounded-[8px] text-[13px] font-medium cursor-pointer transition-colors"
              style={{
                background: active ? 'var(--select-bg)' : 'transparent',
                color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                justifyContent: collapsed ? 'center' : 'flex-start',
              }}
            >
              <Icon size={16} />
              {!collapsed && <span className="truncate">{t(locale, item.labelKey)}</span>}
              {!collapsed && item.id === 'settings' && updateInfo?.hasUpdate && (
                <span className="ml-auto update-breathe-dot" />
              )}
              {!collapsed && item.id === 'router' && proxy?.running && (
                <span
                  className="ml-auto w-1.5 h-1.5 rounded-full"
                  style={{
                    background: proxy.budgetPaused
                      ? 'var(--probe-err)'
                      : proxy.globalTakeoverEnabled
                        ? 'var(--brand)'
                        : 'var(--probe-ok)',
                  }}
                />
              )}
            </button>
          )
        })}
      </nav>

      {/* Bottom fixed 66code balance & controls strip */}
      <div
        className="p-2.5 flex flex-col gap-2"
        style={{ borderTop: '1px solid var(--border-subtle)' }}
      >
        {/* Always-accessible lightweight in-app update button (1-click upgrade when available, 1-click check otherwise) */}
        {updateInfo?.hasUpdate ? (
          <button
            type="button"
            onClick={() => onPerformUpdate?.()}
            disabled={updatingApp}
            className="w-full relative overflow-hidden flex items-center justify-between gap-2 px-2.5 h-8 rounded-[8px] text-[12px] font-medium cursor-pointer transition-colors"
            style={{
              background: 'var(--accent-soft)',
              border: '1px solid var(--accent-border)',
              color: 'var(--accent-text)',
              justifyContent: collapsed ? 'center' : 'space-between',
            }}
            title={
              updatingApp
                ? locale === 'zh'
                  ? `正在下载 v${updateInfo.latestVersion} (${updateProgress ?? 0}%)`
                  : `Downloading v${updateInfo.latestVersion} (${updateProgress ?? 0}%)`
                : locale === 'zh'
                  ? `一键静默升级至 v${updateInfo.latestVersion}`
                  : `Upgrade to v${updateInfo.latestVersion}`
            }
          >
            <span className="flex items-center gap-1.5 truncate">
              {updatingApp ? (
                <Loader2 size={13} className="animate-spin shrink-0" />
              ) : (
                <ArrowUpCircle size={13} className="shrink-0" style={{ color: 'var(--brand)' }} />
              )}
              {!collapsed && (
                <span className="truncate num">
                  {updatingApp
                    ? updateProgress != null && updateProgress >= 100
                      ? locale === 'zh'
                        ? '安装重启中...'
                        : 'Installing...'
                      : locale === 'zh'
                        ? `升级中 ${updateProgress ?? 0}%`
                        : `Updating ${updateProgress ?? 0}%`
                    : locale === 'zh'
                      ? `升级 v${updateInfo.latestVersion}`
                      : `Update v${updateInfo.latestVersion}`}
                </span>
              )}
            </span>
            {!collapsed && !updatingApp && (
              <span
                className="text-[11px] px-1.5 py-0.5 rounded-[5px] shrink-0"
                style={{ background: 'var(--brand)', color: 'var(--text-on-accent)' }}
              >
                {locale === 'zh' ? '立即更新' : 'Update'}
              </span>
            )}
            {updatingApp && (
              <span
                className="absolute bottom-0 left-0 h-[2px] transition-all"
                style={{
                  width: `${Math.max(6, updateProgress ?? 0)}%`,
                  background: 'var(--brand)',
                }}
              />
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onCheckUpdate?.()}
            disabled={checkingUpdate}
            className="w-full flex items-center justify-between gap-2 px-2.5 h-8 rounded-[8px] text-[12px] font-medium cursor-pointer transition-colors"
            style={{
              background: 'var(--bg-2)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              justifyContent: collapsed ? 'center' : 'space-between',
            }}
            title={locale === 'zh' ? '检查客户端新版本' : 'Check for updates'}
          >
            <span className="flex items-center gap-1.5 truncate">
              <RefreshCw
                size={13}
                className={checkingUpdate ? 'animate-spin shrink-0' : 'shrink-0'}
                style={{ color: 'var(--brand)' }}
              />
              {!collapsed && (
                <span className="truncate">
                  {checkingUpdate
                    ? locale === 'zh'
                      ? '检查更新中...'
                      : 'Checking...'
                    : locale === 'zh'
                      ? '检查更新'
                      : 'Check Update'}
                </span>
              )}
            </span>
            {!collapsed && (
              <span className="font-mono text-[11px] text-fg-tertiary num shrink-0">v{appVer}</span>
            )}
          </button>
        )}

        {/* Issue feedback placed right below Check Update and ABOVE the account/admin card */}
        <button
          type="button"
          onClick={onOpenFeedback}
          className="w-full flex items-center gap-2 h-8 px-2.5 rounded-[8px] text-[12px] font-medium cursor-pointer transition-colors"
          style={{
            background: 'var(--bg-2)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
            justifyContent: collapsed ? 'center' : 'flex-start',
          }}
          title={locale === 'zh' ? '反馈 Bug 或建议给运营团队' : 'Report a Bug / Feedback'}
        >
          <MessageSquareWarning size={14} style={{ color: 'var(--brand)' }} />
          {!collapsed && <span>{locale === 'zh' ? '问题反馈' : 'Report Issue'}</span>}
        </button>

        {!collapsed ? (
          <div
            onClick={() => onSelectTab('account')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelectTab('account')
              }
            }}
            className="w-full text-left p-2.5 rounded-[10px] cursor-pointer transition-colors"
            style={{
              background: 'var(--bg-2)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-medium text-fg-tertiary flex items-center gap-1.5 truncate">
                <ShieldCheck size={12} style={{ color: 'var(--brand)' }} />
                <span className="truncate">
                  {auth?.loggedIn ? auth.user?.username || '66code' : t(locale, 'notLoggedIn')}
                </span>
              </span>
              <span
                className="text-[11px] px-1.5 py-0.5 rounded-full shrink-0"
                style={{
                  background: auth?.loggedIn ? 'var(--success-soft)' : 'var(--neutral-soft)',
                  color: auth?.loggedIn ? 'var(--success-text)' : 'var(--text-tertiary)',
                }}
              >
                {auth?.loggedIn ? (locale === 'zh' ? '在线' : 'Online') : 'BYOK'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span className="num font-mono text-[16px] font-semibold text-fg truncate">
                  {auth?.loggedIn && auth.user
                    ? `¥${Number(auth.user.balance || 0).toFixed(2)}`
                    : t(locale, 'signInNow')}
                </span>
                {(proxy || todaySpendYuan !== undefined) && (
                  <span className="num text-[10.5px] text-fg-tertiary shrink-0">
                    {locale === 'zh' ? '今日' : 'Today'} ¥{(todaySpendYuan ?? proxy?.todaySpendYuan ?? 0).toFixed(2)}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenRecharge()
                }}
                title={locale === 'zh' ? '充值或使用兑换码' : 'Top up or redeem code'}
                aria-label={locale === 'zh' ? '充值' : 'Top up'}
                className="w-6 h-6 rounded-[6px] inline-grid place-items-center shrink-0 cursor-pointer transition-colors"
                style={{
                  background: 'var(--accent-soft)',
                  color: 'var(--accent-text)',
                  border: '1px solid var(--accent-border)',
                }}
              >
                <Plus size={13} />
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => onSelectTab('account')}
            className="w-full h-9 rounded-[8px] flex items-center justify-center cursor-pointer"
            style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
            title={auth?.loggedIn ? `¥${Number(auth.user?.balance || 0).toFixed(2)}` : t(locale, 'notLoggedIn')}
          >
            <Wallet size={15} style={{ color: 'var(--brand)' }} />
          </button>
        )}

        <div className={`flex items-center ${collapsed ? 'flex-col gap-1' : 'justify-between'}`}>
          <button
            onClick={onToggleTheme}
            className="btn-ghost !h-8 text-[12px]"
            title={theme === 'dark' ? t(locale, 'themeLight') : t(locale, 'themeDark')}
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            {!collapsed && <span>{theme === 'dark' ? t(locale, 'themeDark') : t(locale, 'themeLight')}</span>}
          </button>
          <button
            onClick={onToggleLocale}
            className="btn-ghost !h-8 text-[12px]"
            title="Switch Language"
          >
            <Languages size={14} />
            {!collapsed && <span>{locale === 'zh' ? '中文' : 'EN'}</span>}
          </button>
        </div>
      </div>
    </aside>
  )
}
