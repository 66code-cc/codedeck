import React, { useCallback, useEffect, useState } from 'react'
import {
  ArrowUpCircle,
  Check,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Laptop,
  Loader2,
  MessageSquareWarning,
  Monitor,
  Moon,
  Palette,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  ipc,
  type AccentPreset,
  type StorageOverview,
  type SystemPreferences,
  type ThemeMode,
  type UiScale,
} from '@/lib/ipc'
import type { AppUpdateInfo } from '@codedeck/shared/types'

type SettingsSection = 'update' | 'appearance' | 'general' | 'storage' | 'migration'

interface SettingsPageProps {
  prefs: SystemPreferences
  updateInfo: AppUpdateInfo | null
  checkingUpdate: boolean
  updatingApp: boolean
  updateProgress: number | null
  onUpdatePrefs: (patch: Partial<SystemPreferences>) => Promise<void>
  onCheckUpdate: () => Promise<void>
  onPerformUpdate: () => Promise<void>
  onRescanAgents: () => Promise<void>
  onOpenFeedback: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const ACCENT_OPTIONS: Array<{
  id: AccentPreset
  name: string
  desc: string
  swatch: string
}> = [
  { id: 'cobalt', name: '66code 钴蓝', desc: '默认主站同源强调色', swatch: '#3B82F6' },
  { id: 'rams-orange', name: '信号橙', desc: 'Braun 工业仪器克制橙', swatch: '#FF5500' },
  { id: 'emerald', name: '静谧翡翠', desc: '低疲劳终端工作室绿', swatch: '#10B981' },
  { id: 'graphite', name: '极简石墨', desc: '纯黑白画廊单色方案', swatch: '#71717A' },
]

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const ToggleRow: React.FC<{
  title: string
  desc: string
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}> = ({ title, desc, checked, disabled, onChange }) => (
  <div className="flex items-center justify-between gap-4 py-3.5">
    <div className="min-w-0">
      <div className="text-[13.5px] font-medium text-fg">{title}</div>
      <div className="text-[12px] text-fg-secondary mt-0.5">{desc}</div>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full cursor-pointer transition-colors disabled:opacity-45"
      style={{
        background: checked ? 'var(--brand)' : 'var(--bg-4)',
        border: '1px solid var(--border-default)',
      }}
    >
      <span
        className="inline-block h-4 w-4 rounded-full transition-transform"
        style={{
          background: '#ffffff',
          transform: checked ? 'translateX(22px)' : 'translateX(3px)',
        }}
      />
    </button>
  </div>
)

export const SettingsPage: React.FC<SettingsPageProps> = ({
  prefs,
  updateInfo,
  checkingUpdate,
  updatingApp,
  updateProgress,
  onUpdatePrefs,
  onCheckUpdate,
  onPerformUpdate,
  onRescanAgents,
  onOpenFeedback,
  onToast,
}) => {
  const [section, setSection] = useState<SettingsSection>(() => {
    const q = new URLSearchParams(window.location.search).get('section') as SettingsSection | null
    return q && ['update', 'appearance', 'general', 'storage', 'migration'].includes(q)
      ? q
      : 'update'
  })
  const [storage, setStorage] = useState<StorageOverview | null>(null)
  const [loadingStorage, setLoadingStorage] = useState(false)
  const [cleaningCache, setCleaningCache] = useState(false)
  const [compactingDb, setCompactingDb] = useState(false)
  const [rescanning, setRescanning] = useState(false)

  // Custom proxy draft input
  const [proxyInput, setProxyInput] = useState(prefs.customHttpProxy || '')
  useEffect(() => {
    setProxyInput(prefs.customHttpProxy || '')
  }, [prefs.customHttpProxy])

  // Backup / Migration state
  const [includeSecrets, setIncludeSecrets] = useState(true)
  const [passphrase, setPassphrase] = useState('')
  const [exportedBundle, setExportedBundle] = useState('')
  const [importText, setImportText] = useState('')
  const [importPassphrase, setImportPassphrase] = useState('')
  const [migrating, setMigrating] = useState(false)

  const refreshStorage = useCallback(async () => {
    setLoadingStorage(true)
    try {
      setStorage(await ipc.getStorageOverview())
    } catch (err) {
      onToast(`读取缓存目录失败：${String(err)}`, 'error')
    } finally {
      setLoadingStorage(false)
    }
  }, [onToast])

  useEffect(() => {
    if (section === 'storage' && !storage) {
      void refreshStorage()
    }
  }, [section, storage, refreshStorage])

  const handlePickCacheDir = async () => {
    try {
      const picked = await ipc.pickLocalDirectory('选择 CodeDeck 下载与缓存目录')
      if (!picked) return
      await onUpdatePrefs({ customCacheDir: picked })
      await refreshStorage()
      onToast(`缓存目录已切换至 ${picked}`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleResetCacheDir = async () => {
    try {
      await onUpdatePrefs({ customCacheDir: null })
      await refreshStorage()
      onToast('已恢复默认缓存目录', 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleClearCache = async () => {
    setCleaningCache(true)
    try {
      const res = await ipc.clearLocalCache()
      await refreshStorage()
      onToast(
        res.removedFiles > 0
          ? `已清理 ${res.removedFiles} 个缓存文件，释放 ${formatBytes(res.freedBytes)}`
          : '当前下载与更新缓存已为空',
        'success',
      )
    } catch (err) {
      onToast(`清理缓存失败：${String(err)}`, 'error')
    } finally {
      setCleaningCache(false)
    }
  }

  const handleCompactDb = async () => {
    setCompactingDb(true)
    try {
      const res = await ipc.compactVaultDb()
      await refreshStorage()
      onToast(
        `数据库整理完成：${formatBytes(res.beforeBytes)} → ${formatBytes(res.afterBytes)}（释放 ${formatBytes(res.savedBytes)}）`,
        'success',
      )
    } catch (err) {
      onToast(`整理数据库失败：${String(err)}`, 'error')
    } finally {
      setCompactingDb(false)
    }
  }

  const handleSaveProxy = async (e: React.FormEvent) => {
    e.preventDefault()
    await onUpdatePrefs({ customHttpProxy: proxyInput.trim() || null })
    onToast(proxyInput.trim() ? '已保存自定义网络代理' : '已清除自定义代理，恢复直连', 'success')
  }

  const handleExportBundle = async () => {
    if (includeSecrets && passphrase.trim().length < 4) {
      onToast('包含密钥导出时，请设置至少 4 位加密口令', 'error')
      return
    }
    setMigrating(true)
    try {
      const res = await ipc.exportConfigBundle(includeSecrets, includeSecrets ? passphrase.trim() : undefined)
      setExportedBundle(res.bundleJson)
      try {
        await navigator.clipboard.writeText(res.bundleJson)
        onToast(`已导出迁移包并复制到剪贴板（${res.providersCount} 个供应商 / ${res.mcpServersCount} 个 MCP）`, 'success')
      } catch {
        onToast('迁移包已生成，请全选复制保存', 'success')
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setMigrating(false)
    }
  }

  const handleImportBundle = async () => {
    if (!importText.trim()) {
      onToast('请粘贴要导入的迁移包 JSON 内容', 'error')
      return
    }
    setMigrating(true)
    try {
      const sum = await ipc.importConfigBundle(importText.trim(), importPassphrase.trim() || undefined)
      setImportText('')
      setImportPassphrase('')
      onToast(
        `导入完成：供应商 ${sum.providersImported} · 密钥 ${sum.secretsRestored} · MCP ${sum.mcpServersImported} · 资产 ${sum.assetsImported}`,
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setMigrating(false)
    }
  }

  const navItems: Array<{
    id: SettingsSection
    label: string
    icon: React.FC<{ size?: number }>
    dot?: boolean
  }> = [
    { id: 'update', label: '版本与更新', icon: ArrowUpCircle, dot: Boolean(updateInfo?.hasUpdate) },
    { id: 'appearance', label: '外观与主题', icon: Palette },
    { id: 'general', label: '常规与自启', icon: Power },
    { id: 'storage', label: '存储与缓存', icon: HardDrive },
    { id: 'migration', label: '备份与迁移', icon: ShieldCheck },
  ]

  const currentVersion = updateInfo?.currentVersion || '0.1.12'

  return (
    <div className="h-full flex flex-col overflow-hidden bg-surface-0">
      {/* Slim header */}
      <header
        className="px-6 h-14 flex items-center justify-between shrink-0"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2.5">
          <SlidersHorizontal size={16} style={{ color: 'var(--brand)' }} />
          <h1 className="text-[15px] font-semibold tracking-tight text-fg">系统设置</h1>
          <span className="font-mono text-[12px] text-fg-tertiary num">v{currentVersion}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onCheckUpdate()}
            disabled={checkingUpdate || updatingApp}
            className="btn-secondary !h-8 text-[12.5px]"
          >
            <RefreshCw size={13} className={checkingUpdate ? 'animate-spin' : ''} />
            <span>{checkingUpdate ? '检查中...' : '检查更新'}</span>
          </button>
          {updateInfo?.hasUpdate && (
            <button
              type="button"
              onClick={() => void onPerformUpdate()}
              disabled={updatingApp}
              className="btn-primary !h-8 text-[12.5px]"
            >
              {updatingApp ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              <span className="num">
                {updatingApp ? `升级中 ${updateProgress ?? 0}%` : `升级到 v${updateInfo.latestVersion}`}
              </span>
            </button>
          )}
        </div>
      </header>

      {/* Two-column restrained settings workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left sub-navigation rail */}
        <aside
          className="w-[204px] shrink-0 p-3 flex flex-col gap-1 overflow-y-auto"
          style={{ borderRight: '1px solid var(--border-subtle)', background: 'var(--bg-1)' }}
        >
          {navItems.map((item) => {
            const Icon = item.icon
            const active = section === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className="w-full flex items-center gap-2.5 h-9 px-3 rounded-[8px] text-[13px] font-medium cursor-pointer transition-colors"
                style={{
                  background: active ? 'var(--select-bg)' : 'transparent',
                  color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                <Icon size={15} />
                <span className="truncate">{item.label}</span>
                {item.dot && (
                  <span
                    className="ml-auto w-2 h-2 rounded-full shrink-0"
                    style={{ background: 'var(--brand)' }}
                  />
                )}
              </button>
            )
          })}
        </aside>

        {/* Right detail pane with generous whitespace */}
        <div className="flex-1 min-w-0 overflow-y-auto px-8 py-7">
          <div className="max-w-[720px] flex flex-col gap-6">
            {/* ==================== 1. 版本与更新 ==================== */}
            {section === 'update' && (
              <>
                <section className="surface-card p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h2 className="text-[17px] font-semibold text-fg">CodeDeck 客户端版本</h2>
                        <span
                          className="badge-pill font-mono num"
                          style={{
                            background: updateInfo?.hasUpdate ? 'var(--accent-soft)' : 'var(--success-soft)',
                            color: updateInfo?.hasUpdate ? 'var(--accent-text)' : 'var(--success-text)',
                          }}
                        >
                          {updateInfo?.hasUpdate
                            ? `可升级 v${updateInfo.latestVersion}`
                            : `v${currentVersion} · 已是最新`}
                        </span>
                      </div>
                      <p className="text-[12.5px] text-fg-secondary mt-1.5">
                        优先直连 66code 官方高速源校验最新版本，下载完成后支持静默覆盖原安装目录并自动重启，保留全部本地配置与密钥。
                      </p>
                    </div>
                  </div>

                  {/* Live download progress bar */}
                  {updatingApp && (
                    <div className="mt-5">
                      <div className="flex items-center justify-between text-[12px] text-fg-secondary mb-1.5 num">
                        <span>
                          {updateProgress != null && updateProgress >= 100
                            ? '下载完成，正在静默替换并重启 CodeDeck...'
                            : `正在高速下载 v${updateInfo?.latestVersion} 安装包...`}
                        </span>
                        <span className="font-mono font-medium text-fg">{updateProgress ?? 0}%</span>
                      </div>
                      <div
                        className="w-full h-1.5 rounded-full overflow-hidden"
                        style={{ background: 'var(--bg-3)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(4, updateProgress ?? 0)}%`,
                            background: 'var(--brand)',
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Release notes preview when update is available */}
                  {updateInfo?.hasUpdate && updateInfo.notes && (
                    <div
                      className="mt-4 p-3.5 rounded-[10px] text-[12.5px] text-fg-secondary leading-relaxed whitespace-pre-line"
                      style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                    >
                      <div className="text-[11.5px] font-medium text-fg-tertiary mb-1">
                        v{updateInfo.latestVersion} 更新说明
                        {updateInfo.assetSizeBytes > 0 && (
                          <span className="ml-2 font-mono num">
                            ({formatBytes(updateInfo.assetSizeBytes)})
                          </span>
                        )}
                      </div>
                      {updateInfo.notes}
                    </div>
                  )}

                  <div className="mt-5 flex flex-wrap items-center gap-2.5">
                    {updateInfo?.hasUpdate ? (
                      <button
                        type="button"
                        onClick={() => void onPerformUpdate()}
                        disabled={updatingApp}
                        className="btn-primary"
                      >
                        {updatingApp ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                        <span>
                          {updatingApp
                            ? `正在升级 (${updateProgress ?? 0}%)`
                            : `一键静默升级至 v${updateInfo.latestVersion}`}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void onCheckUpdate()}
                        disabled={checkingUpdate}
                        className="btn-primary"
                      >
                        <RefreshCw size={14} className={checkingUpdate ? 'animate-spin' : ''} />
                        <span>{checkingUpdate ? '正在检查...' : '立即检查更新'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void ipc.openExternal('https://66code.cc/codedeck.html')}
                      className="btn-secondary"
                    >
                      <ExternalLink size={13} />
                      <span>官网下载页</span>
                    </button>

                    <button
                      type="button"
                      onClick={onOpenFeedback}
                      className="btn-ghost"
                    >
                      <MessageSquareWarning size={13} style={{ color: 'var(--brand)' }} />
                      <span>反馈问题</span>
                    </button>
                  </div>
                </section>

                <section className="surface-card px-6 py-2 divide-subtle">
                  <ToggleRow
                    title="启动时自动检查新版本"
                    desc="后台静默查询 66code 官方发布清单，有新版本时在侧栏提示一键更新"
                    checked={prefs.autoCheckUpdates}
                    onChange={(v) => void onUpdatePrefs({ autoCheckUpdates: v })}
                  />
                  <div className="flex items-center justify-between py-3.5 text-[12.5px]">
                    <div>
                      <div className="font-medium text-fg">开源协议与项目仓库</div>
                      <div className="text-[12px] text-fg-secondary mt-0.5">
                        MIT License · 密钥仅存于本机系统钥匙串，不上传任何私密凭据
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void ipc.openExternal('https://github.com/66code-cc/codedeck')}
                      className="btn-ghost text-[12px]"
                    >
                      <span>GitHub 仓库</span>
                      <ExternalLink size={12} />
                    </button>
                  </div>
                </section>
              </>
            )}

            {/* ==================== 2. 外观与主题管理 ==================== */}
            {section === 'appearance' && (
              <>
                <section className="surface-card p-6">
                  <h2 className="text-[15.5px] font-semibold text-fg">主题模式</h2>
                  <p className="text-[12.5px] text-fg-secondary mt-1">
                    在深色温润石墨、浅色暖纸画廊或跟随操作系统外观之间自由切换
                  </p>
                  <div className="mt-4 grid grid-cols-3 gap-3">
                    {(
                      [
                        { id: 'dark', label: '深色石墨', desc: '低眩光 OLED 暗色', icon: Moon },
                        { id: 'light', label: '浅色暖纸', desc: '日光画廊极简浅色', icon: Sun },
                        { id: 'system', label: '跟随系统', desc: '自动同步系统深浅色', icon: Monitor },
                      ] as Array<{ id: ThemeMode; label: string; desc: string; icon: React.FC<{ size?: number }> }>
                    ).map((opt) => {
                      const Icon = opt.icon
                      const active = prefs.themeMode === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => void onUpdatePrefs({ themeMode: opt.id })}
                          className="p-3.5 rounded-[10px] text-left cursor-pointer transition-all"
                          style={{
                            background: active ? 'var(--select-bg)' : 'var(--bg-2)',
                            border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                          }}
                        >
                          <div className="flex items-center justify-between">
                            <Icon size={16} />
                            {active && <Check size={14} style={{ color: 'var(--brand)' }} />}
                          </div>
                          <div className="text-[13.5px] font-medium text-fg mt-2.5">{opt.label}</div>
                          <div className="text-[11.5px] text-fg-tertiary mt-0.5">{opt.desc}</div>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="surface-card p-6">
                  <h2 className="text-[15.5px] font-semibold text-fg">主题强调色管理</h2>
                  <p className="text-[12.5px] text-fg-secondary mt-1">
                    全局严格保持单一克制强调色，即时生效并持久保存
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    {ACCENT_OPTIONS.map((opt) => {
                      const active = prefs.accentPreset === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => void onUpdatePrefs({ accentPreset: opt.id })}
                          className="flex items-center gap-3 p-3.5 rounded-[10px] text-left cursor-pointer transition-all"
                          style={{
                            background: active ? 'var(--select-bg)' : 'var(--bg-2)',
                            border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                          }}
                        >
                          <span
                            className="w-6 h-6 rounded-full shrink-0 flex items-center justify-center"
                            style={{ background: opt.swatch }}
                          >
                            {active && <Check size={13} color="#ffffff" />}
                          </span>
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-fg">{opt.name}</div>
                            <div className="text-[11.5px] text-fg-tertiary truncate">{opt.desc}</div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="surface-card p-6 flex flex-col gap-5">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] font-medium text-fg">界面语言</div>
                      <div className="text-[12px] text-fg-secondary mt-0.5">切换客户端导航与操作提示语言</div>
                    </div>
                    <div
                      className="inline-flex p-1 rounded-[9px]"
                      style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                    >
                      {(
                        [
                          { id: 'zh', label: '简体中文' },
                          { id: 'en', label: 'English' },
                        ] as const
                      ).map((l) => (
                        <button
                          key={l.id}
                          type="button"
                          onClick={() => void onUpdatePrefs({ locale: l.id })}
                          className="px-3 h-7 rounded-[6px] text-[12.5px] font-medium cursor-pointer transition-colors"
                          style={{
                            background: prefs.locale === l.id ? 'var(--bg-4)' : 'transparent',
                            color: prefs.locale === l.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          {l.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    className="pt-4 flex items-center justify-between gap-4"
                    style={{ borderTop: '1px solid var(--border-subtle)' }}
                  >
                    <div>
                      <div className="text-[13.5px] font-medium text-fg">界面排版密度</div>
                      <div className="text-[12px] text-fg-secondary mt-0.5">适配高分屏或小屏笔记本的字号比例</div>
                    </div>
                    <div
                      className="inline-flex p-1 rounded-[9px]"
                      style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                    >
                      {(
                        [
                          { id: 'compact', label: '紧凑' },
                          { id: 'default', label: '标准' },
                          { id: 'comfortable', label: '舒适' },
                        ] as Array<{ id: UiScale; label: string }>
                      ).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => void onUpdatePrefs({ uiScale: s.id })}
                          className="px-3 h-7 rounded-[6px] text-[12.5px] font-medium cursor-pointer transition-colors"
                          style={{
                            background: prefs.uiScale === s.id ? 'var(--bg-4)' : 'transparent',
                            color: prefs.uiScale === s.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* ==================== 3. 常规与开机自启 ==================== */}
            {section === 'general' && (
              <>
                <section className="surface-card px-6 py-2 divide-subtle">
                  <ToggleRow
                    title="开机自动启动 CodeDeck"
                    desc="登录系统后自动在后台启动控制塔（写入系统用户级自启项，无需管理员权限）"
                    checked={prefs.autoLaunch}
                    onChange={(v) => void onUpdatePrefs({ autoLaunch: v })}
                  />
                  <ToggleRow
                    title="启动时最小化到系统托盘"
                    desc="开机或手动启动时不弹出主窗口，需要时点击右下角托盘图标呼出"
                    checked={prefs.startMinimized}
                    onChange={(v) => void onUpdatePrefs({ startMinimized: v })}
                  />
                  <ToggleRow
                    title="关闭主窗口时最小化到托盘"
                    desc="点右上角关闭按钮仅隐藏窗口，保持本地省钱代理持续在线；关闭后则直接退出"
                    checked={prefs.closeToTray}
                    onChange={(v) => void onUpdatePrefs({ closeToTray: v })}
                  />
                  <ToggleRow
                    title="官方工具下载优先使用国内镜像源"
                    desc="安装 npm / PyPI 类终端 AI 工具时默认走 npmmirror 与清华源，提升国内安装成功率"
                    checked={prefs.preferChinaMirror}
                    onChange={(v) => void onUpdatePrefs({ preferChinaMirror: v })}
                  />
                </section>

                <section className="surface-card p-6">
                  <h2 className="text-[15px] font-semibold text-fg">自定义网络代理（可选）</h2>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    留空即默认直连 66code 与国内源；仅在需要拉取 GitHub 技能或海外直链受限时填写。
                  </p>
                  <form onSubmit={handleSaveProxy} className="mt-3.5 flex items-center gap-2.5">
                    <input
                      value={proxyInput}
                      onChange={(e) => setProxyInput(e.target.value)}
                      placeholder="例如：http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
                      className="input-field flex-1 font-mono text-[12.5px]"
                    />
                    <button type="submit" className="btn-secondary shrink-0">
                      保存代理
                    </button>
                  </form>
                </section>

                <section className="surface-card p-5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-fg">强制重新检测本机 AI 工具</div>
                    <div className="text-[12px] text-fg-secondary mt-0.5">
                      刚安装或移动了 ChatGPT / Claude / Cursor / Harness 后可手动刷新本机路径缓存
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={rescanning}
                    onClick={async () => {
                      setRescanning(true)
                      try {
                        await onRescanAgents()
                        onToast('已完成本机 AI 工具重新扫描', 'success')
                      } finally {
                        setRescanning(false)
                      }
                    }}
                    className="btn-secondary shrink-0"
                  >
                    <RefreshCw size={13} className={rescanning ? 'animate-spin' : ''} />
                    <span>{rescanning ? '扫描中...' : '立即重扫'}</span>
                  </button>
                </section>
              </>
            )}

            {/* ==================== 4. 存储与缓存目录 ==================== */}
            {section === 'storage' && (
              <>
                <section className="surface-card p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[15.5px] font-semibold text-fg">下载与缓存目录</h2>
                      <p className="text-[12px] text-fg-secondary mt-1">
                        指定软件更新包与官方工具安装包的本地缓存目录，避免占用 C 盘空间
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => void handlePickCacheDir()} className="btn-secondary !h-8 text-[12.5px]">
                        <FolderOpen size={13} />
                        <span>更改目录</span>
                      </button>
                      {prefs.customCacheDir && (
                        <button type="button" onClick={() => void handleResetCacheDir()} className="btn-ghost !h-8 text-[12px]">
                          <RotateCcw size={12} />
                          <span>恢复默认</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    className="mt-3.5 px-3.5 py-2.5 rounded-[8px] font-mono text-[12px] text-fg-secondary flex items-center justify-between gap-3"
                    style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                  >
                    <span className="truncate">{storage?.effectiveCacheDir || prefs.customCacheDir || '默认系统缓存目录'}</span>
                    <button
                      type="button"
                      onClick={() => {
                        const target = storage?.effectiveCacheDir || prefs.customCacheDir
                        if (target) void ipc.openLocalDirectory(target)
                      }}
                      className="text-[11.5px] shrink-0 cursor-pointer hover:underline"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      打开目录
                    </button>
                  </div>
                </section>

                <section className="surface-card p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                      <h2 className="text-[15.5px] font-semibold text-fg">本地存储占用</h2>
                      <p className="text-[12px] text-fg-secondary mt-0.5 num">
                        {storage
                          ? `总计 ${formatBytes(storage.totalBytes)} · 可清理缓存 ${formatBytes(storage.cacheBytes)} · WAL 日志 ${formatBytes(storage.walBytes)}`
                          : '正在统计各目录占用...'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleClearCache()}
                        disabled={cleaningCache}
                        className="btn-secondary !h-8 text-[12.5px]"
                      >
                        <Trash2 size={13} />
                        <span>{cleaningCache ? '清理中...' : '清理更新与下载缓存'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCompactDb()}
                        disabled={compactingDb}
                        className="btn-secondary !h-8 text-[12.5px]"
                      >
                        <Database size={13} />
                        <span>{compactingDb ? '整理中...' : '压缩数据库'}</span>
                      </button>
                    </div>
                  </div>

                  {loadingStorage && !storage ? (
                    <div className="py-6 text-center text-[12.5px] text-fg-tertiary">正在计算磁盘占用...</div>
                  ) : (
                    <div className="divide-subtle">
                      {(storage?.entries || []).map((entry) => (
                        <div key={entry.id} className="py-3 flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-medium text-fg">{entry.label}</span>
                              <span className="font-mono text-[11.5px] text-fg-tertiary num">
                                {formatBytes(entry.bytes)}
                              </span>
                            </div>
                            <div className="text-[11.5px] text-fg-tertiary mt-0.5 truncate font-mono">
                              {entry.path}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void ipc.openLocalDirectory(entry.path)}
                            className="btn-ghost !h-7 !px-2.5 text-[12px] shrink-0"
                          >
                            <FolderOpen size={12} />
                            <span>打开</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}

            {/* ==================== 5. 备份与加密迁移 ==================== */}
            {section === 'migration' && (
              <>
                <section className="surface-card p-6">
                  <div className="flex items-center gap-2">
                    <Laptop size={16} style={{ color: 'var(--brand)' }} />
                    <h2 className="text-[15.5px] font-semibold text-fg">整包配置导出（换机迁移）</h2>
                  </div>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    一键打包供应商、路由规则、MCP 服务、已安装资产与工作区；开启含密钥导出时强制使用 AES-256-GCM 加密。
                  </p>

                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-[12.5px] text-fg cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeSecrets}
                        onChange={(e) => setIncludeSecrets(e.target.checked)}
                      />
                      <span>包含加密 API Key 与 MCP 凭据</span>
                    </label>
                    {includeSecrets && (
                      <input
                        type="password"
                        value={passphrase}
                        onChange={(e) => setPassphrase(e.target.value)}
                        placeholder="设置加密口令（至少 4 位）"
                        className="input-field !w-56 !h-8 text-[12.5px]"
                      />
                    )}
                    <button
                      type="button"
                      disabled={migrating}
                      onClick={() => void handleExportBundle()}
                      className="btn-primary !h-8 text-[12.5px]"
                    >
                      <Download size={13} />
                      <span>导出迁移包</span>
                    </button>
                  </div>

                  {exportedBundle && (
                    <textarea
                      readOnly
                      value={exportedBundle}
                      rows={5}
                      className="mt-3 w-full rounded-[8px] p-3 font-mono text-[11.5px] text-fg-secondary"
                      style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                    />
                  )}
                </section>

                <section className="surface-card p-6">
                  <h2 className="text-[15.5px] font-semibold text-fg">导入迁移包</h2>
                  <p className="text-[12px] text-fg-secondary mt-1">
                    粘贴先前导出的 `codedeck-bundle-v1` JSON，如有加密密钥段请输入导出时设置的口令。
                  </p>
                  <textarea
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder='粘贴 {"format":"codedeck-bundle-v1", ...}'
                    rows={4}
                    className="mt-3 w-full rounded-[8px] p-3 font-mono text-[12px] text-fg outline-none"
                    style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
                  />
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    <input
                      type="password"
                      value={importPassphrase}
                      onChange={(e) => setImportPassphrase(e.target.value)}
                      placeholder="解密口令（无加密密钥时可留空）"
                      className="input-field !w-64 !h-8 text-[12.5px]"
                    />
                    <button
                      type="button"
                      disabled={migrating}
                      onClick={() => void handleImportBundle()}
                      className="btn-secondary !h-8 text-[12.5px]"
                    >
                      <Upload size={13} />
                      <span>立即导入恢复</span>
                    </button>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
