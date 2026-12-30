import React, { useEffect, useMemo, useState } from 'react'
import {
  Download,
  Play,
  RefreshCw,
  Search,
  Monitor,
  Terminal,
  History,
  Wrench,
  RotateCcw,
  X,
  CheckCircle2,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import { ipc, type AuthState, type CodexOwnershipStatus, type EnvDoctorReport } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import { OfficialDownloadModal } from '@/components/OfficialDownloadModal'
import { KeyModelCatalogModal } from '@/components/KeyModelCatalogModal'
import { CodexExternalGuardModal } from '@/components/CodexExternalGuardModal'
import type { ConfigSnapshot, DetectedAgentStatus, ProviderConfig, ProxyStatus } from '@codedeck/shared/types'

interface AgentsPageProps {
  auth?: AuthState | null
  agents: DetectedAgentStatus[]
  providers: ProviderConfig[]
  activeProviderId?: string
  proxy?: ProxyStatus | null
  onLaunchCliInWorkspace: (agentId: string) => void
  onRefreshAgents: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const AgentsPage: React.FC<AgentsPageProps> = ({
  auth,
  agents,
  providers,
  activeProviderId,
  proxy,
  onLaunchCliInWorkspace,
  onRefreshAgents,
  onToast,
}) => {
  const { pick } = useI18n()
  const [filter, setFilter] = useState<'all' | 'gui' | 'cli'>('all')
  const [search, setSearch] = useState('')
  const [selectedProviderId, setSelectedProviderId] = useState(activeProviderId || '66code-official')

  const [downloadTarget, setDownloadTarget] = useState<DetectedAgentStatus | null>(null)
  const [installingId, setInstallingId] = useState<string | null>(null)
  const [progressMap, setProgressMap] = useState<Record<string, number>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  // Compact drawers hidden behind toolbar buttons (zero clutter on main screen!)
  const [snapshotsOpen, setSnapshotsOpen] = useState(false)
  const [snapshots, setSnapshots] = useState<ConfigSnapshot[]>([])
  const [envOpen, setEnvOpen] = useState(false)
  const [doctor, setDoctor] = useState<EnvDoctorReport | null>(null)
  const [installingRt, setInstallingRt] = useState<string | null>(null)
  const [catalogModalOpen, setCatalogModalOpen] = useState(false)
  const [externalGuard, setExternalGuard] = useState<{
    mode: 'launch' | 'apply'
    item: DetectedAgentStatus
    status: CodexOwnershipStatus
  } | null>(null)
  const [cleaningGuard, setCleaningGuard] = useState(false)

  useEffect(() => {
    if (activeProviderId && providers.some((p) => p.id === activeProviderId)) {
      setSelectedProviderId(activeProviderId)
    } else if (providers.length > 0 && !providers.some((p) => p.id === selectedProviderId)) {
      setSelectedProviderId(providers[0].id)
    }
  }, [providers, activeProviderId])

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

  const guiCount = agents.filter((a) => a.adapter.tier === 'tier2-gui').length
  const cliCount = agents.filter((a) => a.adapter.tier === 'tier1-cli').length

  // Put consumer GUI Apps FIRST so non-technical users immediately see ChatGPT / Claude / Gemini / Antigravity!
  const filtered = useMemo(() => {
    const priorityIds = ['chatgpt-app', 'claude-app', 'gemini-app', 'antigravity', 'cursor-ide', 'windsurf', 'codex', 'claude-code']
    return agents
      .filter((item) => {
        if (filter === 'gui' && item.adapter.tier !== 'tier2-gui') return false
        if (filter === 'cli' && item.adapter.tier !== 'tier1-cli') return false
        if (!search.trim()) return true
        const q = search.toLowerCase()
        return (
          item.adapter.name.toLowerCase().includes(q) ||
          item.adapter.vendor.toLowerCase().includes(q) ||
          item.adapter.description.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => {
        const aGui = a.adapter.tier === 'tier2-gui' ? 0 : 1
        const bGui = b.adapter.tier === 'tier2-gui' ? 0 : 1
        if (aGui !== bGui) return aGui - bGui
        const pa = priorityIds.indexOf(a.adapter.id)
        const pb = priorityIds.indexOf(b.adapter.id)
        if (pa !== -1 || pb !== -1) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb)
        return a.adapter.name.localeCompare(b.adapter.name)
      })
  }, [agents, filter, search])

  const handleLaunch = async (item: DetectedAgentStatus, bypassExternalGuard = false) => {
    const isCodexTool = item.adapter.id === 'codex' || item.adapter.id === 'chatgpt-app'
    if (item.adapter.config.format !== 'none' && isCodexTool && !bypassExternalGuard) {
      try {
        const ownership = await ipc.inspectCodexOwnership()
        if (ownership.ownership === 'external') {
          setExternalGuard({ mode: 'launch', item, status: ownership })
          return
        }
      } catch {
        // non-blocking
      }
    }

    setBusyId(item.adapter.id)
    try {
      let configApplied = false
      let wasRunning = false
      try {
        wasRunning = await ipc.stopRunningAgent(item.adapter.id)
      } catch {
        wasRunning = false
      }

      if (item.adapter.config.format !== 'none') {
        let providerId = selectedProviderId
        const selectedProv = providers.find((p) => p.id === providerId && p.enabled && Boolean(p.apiKeyMasked))
        if (!selectedProv && auth?.loggedIn) {
          try {
            const keys = await ipc.list66codeKeys()
            let picked = keys.find((k) => k.status === 'active' && k.key) || keys.find((k) => k.key)
            if (!picked) {
              const created = await ipc.create66codeKey({ name: 'CodeDeck 自动生成' })
              if (created?.id && created?.key) picked = created
            }
            if (picked?.key) {
              await ipc.selectActive66codeKey(picked.id, picked.key)
              providerId = '66code-official'
            }
          } catch {
            // fall through
          }
        }
        if (!providerId) {
          onToast(
            pick(
              '请先登录 66code 或在上方选择已绑定 Key 的供应商，再一键配通启动',
              'Sign in to 66code or select a provider with a valid API key first',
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
          onToast(pick(`自动配置 Key 失败，已中止启动：${String(cfgErr)}`, `Auto-config failed: ${String(cfgErr)}`), 'error')
          return
        }
      }
      await ipc.launchAgentApp(item.adapter.id, undefined, false)
      onToast(
        wasRunning
          ? configApplied
            ? pick(
                `检测到 ${item.adapter.name} 正在运行，已自动重启并加载最新 Key 配置`,
                `Restarted ${item.adapter.name} with updated key config`,
              )
            : pick(`已自动重启 ${item.adapter.name}`, `Restarted ${item.adapter.name}`)
          : configApplied
            ? pick(`已自动写好 Key 配置并启动 ${item.adapter.name}`, `Configured key & launched ${item.adapter.name}`)
            : pick(`已注入环境并启动 ${item.adapter.name}`, `Launched ${item.adapter.name}`),
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleApplyConfig = async (item: DetectedAgentStatus, bypassExternalGuard = false) => {
    const isCodexTool = item.adapter.id === 'codex' || item.adapter.id === 'chatgpt-app'
    if (isCodexTool && !bypassExternalGuard) {
      try {
        const ownership = await ipc.inspectCodexOwnership()
        if (ownership.ownership === 'external') {
          setExternalGuard({ mode: 'apply', item, status: ownership })
          return
        }
      } catch {
        // non-blocking
      }
    }

    setBusyId(`cfg-${item.adapter.id}`)
    try {
      await ipc.applyAgentConfig({
        agentId: item.adapter.id,
        providerId: selectedProviderId,
        useLocalProxy: Boolean(proxy?.globalTakeoverEnabled),
      })
      onToast(
        pick(`已为 ${item.adapter.name} 写入配置（原配置已自动备份）`, `Config synced for ${item.adapter.name} (backup saved)`),
        'success',
      )
      await onRefreshAgents()
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setBusyId(null)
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
        await onRefreshAgents()
        setDownloadTarget(null)
        onToast(`检测到本机已安装 ${agent.adapter.name}（已是最新版）`, 'success')
      } else if (res.startsWith('DOWNLOADED:')) {
        onToast(`${agent.adapter.name} 官方安装包已下载并拉起`, 'success')
        setDownloadTarget(null)
      } else {
        onToast(`${agent.adapter.name} 官方版安装完成`, 'success')
        setDownloadTarget(null)
        await onRefreshAgents()
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setInstallingId(null)
    }
  }

  const openSnapshots = async () => {
    setSnapshots(await ipc.listConfigSnapshots())
    setSnapshotsOpen(true)
  }

  const openEnvModal = async () => {
    setEnvOpen(true)
    setDoctor(await ipc.getEnvDoctor())
  }

  const handleInstallRuntime = async (rt: 'node' | 'git' | 'python' | 'uv') => {
    setInstallingRt(rt)
    try {
      const res = await ipc.installPrerequisite(rt)
      if (res.startsWith('OPEN_URL:')) {
        await ipc.openExternal(res.replace('OPEN_URL:', ''))
      } else {
        onToast(`${rt} 安装完成`, 'success')
        setDoctor(await ipc.getEnvDoctor())
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setInstallingRt(null)
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1180px] mx-auto flex flex-col gap-5">
        {/* Clean Minimal Header */}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">
              {pick('工具与官方下载', 'Agents & Official Apps')}
            </h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              {pick(
                '主流 AI 桌面应用与终端工具统一管理，支持官方正版下载与一键启动。',
                'Manage desktop AI apps and CLI agents with official downloads and one-click launch.',
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button onClick={() => setCatalogModalOpen(true)} className="btn-secondary !h-8 text-[12.5px]">
              <SlidersHorizontal size={13} />
              <span>{pick('Key 模型与能力', 'Key Models')}</span>
            </button>
            <button onClick={() => void openEnvModal()} className="btn-ghost !h-8 text-[12.5px]">
              <Wrench size={13} />
              <span>{pick('运行环境', 'Runtimes')}</span>
            </button>
            <button onClick={() => void openSnapshots()} className="btn-ghost !h-8 text-[12.5px]">
              <History size={13} />
              <span>{pick('配置备份', 'Backups')}</span>
            </button>
            <button onClick={() => void onRefreshAgents()} className="btn-secondary !h-8 text-[12.5px]">
              <RefreshCw size={13} />
              <span>{pick('刷新状态', 'Refresh')}</span>
            </button>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-[10px]" style={{ background: 'var(--bg-2)' }}>
            {(
              [
                ['all', pick(`全部 (${agents.length})`, `All (${agents.length})`)],
                ['gui', pick(`桌面应用 (${guiCount})`, `Desktop Apps (${guiCount})`)],
                ['cli', pick(`终端工具 (${cliCount})`, `CLI Agents (${cliCount})`)],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setFilter(k)}
                className="px-3.5 h-7 rounded-[7px] text-[12.5px] font-medium cursor-pointer transition-colors"
                style={{
                  background: filter === k ? 'var(--select-bg)' : 'transparent',
                  color: filter === k ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5">
            {providers.length > 1 && (
              <select
                value={selectedProviderId}
                onChange={(e) => setSelectedProviderId(e.target.value)}
                className="input-field !h-8 !w-auto text-[12px]"
                title={pick('配置注入源', 'Key Provider')}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {pick('密钥源：', 'Key: ')}{p.name}
                  </option>
                ))}
              </select>
            )}
            <div className="relative w-[220px]">
              <Search size={13} className="absolute left-3 top-2.5 text-fg-tertiary" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={pick('搜索工具名称...', 'Search tools...')}
                className="input-field !h-8 !pl-8 text-[12.5px]"
              />
            </div>
          </div>
        </div>

        {/* Clean 3-Column Tool Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filtered.map((item) => {
            const isGui = item.adapter.tier === 'tier2-gui'
            const canAutoConfig = item.adapter.config.format !== 'none'
            return (
              <div key={item.adapter.id} className="surface-card card-lift p-4 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
                        style={{
                          background: item.installed ? 'var(--select-bg)' : 'var(--bg-3)',
                          color: item.installed ? 'var(--brand)' : 'var(--text-secondary)',
                        }}
                      >
                        {isGui ? <Monitor size={15} /> : <Terminal size={15} />}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-semibold text-fg truncate">
                          {item.adapter.name}
                        </div>
                        <div className="text-[11.5px] text-fg-tertiary truncate">
                          {item.adapter.vendor} · {isGui ? pick('桌面应用', 'Desktop App') : pick('终端工具', 'CLI Agent')}
                        </div>
                      </div>
                    </div>

                    <span
                      className="badge-pill shrink-0"
                      style={{
                        background: item.installed ? 'var(--success-soft)' : 'var(--neutral-soft)',
                        color: item.installed ? 'var(--success-text)' : 'var(--text-tertiary)',
                      }}
                    >
                      {item.installed ? pick('已安装', 'Installed') : pick('未安装', 'Not Installed')}
                    </span>
                  </div>

                  <p className="text-[12.5px] text-fg-secondary mt-3 line-clamp-2">
                    {item.adapter.description}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  <div className="flex items-center gap-1.5 text-[11.5px] text-fg-tertiary">
                    <ShieldCheck size={12} style={{ color: 'var(--success-text)' }} />
                    <span>{pick('官方正版', 'Official')}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    {item.installed && canAutoConfig && (
                      <button
                        onClick={() => void handleApplyConfig(item)}
                        disabled={busyId === `cfg-${item.adapter.id}`}
                        className="btn-ghost !h-8 !px-2 text-[12px]"
                      >
                        {busyId === `cfg-${item.adapter.id}`
                          ? pick('写入中...', 'Syncing...')
                          : pick('同步配置', 'Sync Config')}
                      </button>
                    )}

                    {item.installed && !isGui && (
                      <button
                        onClick={() => onLaunchCliInWorkspace(item.adapter.id)}
                        className="btn-ghost !h-8 !px-2 text-[12px]"
                        title={pick('在内嵌工作台终端中打开', 'Open in embedded workspace')}
                      >
                        {pick('工作台', 'Terminal')}
                      </button>
                    )}

                    {item.installed ? (
                      <button
                        onClick={() => void handleLaunch(item)}
                        disabled={busyId === item.adapter.id}
                        className="btn-primary !h-8 !px-3.5 text-[12.5px]"
                      >
                        <Play size={12} />
                        <span>{busyId === item.adapter.id ? pick('启动中...', 'Launching...') : pick('一键启动', 'Launch')}</span>
                      </button>
                    ) : (
                      <button
                        onClick={() => setDownloadTarget(item)}
                        className="btn-secondary !h-8 !px-3 text-[12.5px]"
                      >
                        <Download size={12} />
                        <span>{pick('官方下载', 'Download')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Official Download Dual-Option Modal */}
      <KeyModelCatalogModal
        open={catalogModalOpen}
        scopeId={selectedProviderId}
        title={providers.find((p) => p.id === selectedProviderId)?.name || '66code (主力直连)'}
        baseUrl={providers.find((p) => p.id === selectedProviderId)?.baseUrl}
        apiFormat={providers.find((p) => p.id === selectedProviderId)?.apiFormat}
        onClose={() => setCatalogModalOpen(false)}
        onToast={onToast}
      />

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
          const pending = externalGuard
          setExternalGuard(null)
          if (!pending) return
          if (pending.mode === 'launch') {
            void handleLaunch(pending.item, true)
          } else {
            void handleApplyConfig(pending.item, true)
          }
        }}
      />

      {/* Hidden-by-default Runtime Prerequisite Modal */}
      {envOpen && (
        <div className="modal-backdrop" onClick={() => setEnvOpen(false)}>
          <div className="modal-panel p-5 max-w-[440px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">基础运行环境</h3>
              <button onClick={() => setEnvOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <p className="text-[12px] text-fg-secondary mb-3.5">
              仅使用桌面 App 无需安装任何环境；使用终端 CLI 工具时，缺少的环境可在此一键补齐。
            </p>
            <div className="flex flex-col gap-2">
              {(
                [
                  ['node', 'Node.js', doctor?.nodeVersion],
                  ['git', 'Git', doctor?.gitVersion],
                  ['python', 'Python', doctor?.pythonVersion],
                  ['uv', 'uv', doctor?.uvVersion],
                ] as const
              ).map(([key, label, ver]) => (
                <div
                  key={key}
                  className="px-3.5 py-2.5 rounded-[10px] flex items-center justify-between"
                  style={{ background: 'var(--bg-3)' }}
                >
                  <div className="flex items-center gap-2 text-[13px] text-fg">
                    {ver ? <CheckCircle2 size={14} style={{ color: 'var(--success-text)' }} /> : null}
                    <span className="font-medium">{label}</span>
                  </div>
                  {ver ? (
                    <span className="font-mono text-[11.5px] text-fg-secondary">{ver}</span>
                  ) : (
                    <button
                      onClick={() => void handleInstallRuntime(key)}
                      disabled={installingRt === key}
                      className="btn-secondary !h-7 !px-2.5 text-[12px]"
                    >
                      {installingRt === key ? '安装中...' : '一键安装'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Hidden-by-default Config Backup / Rollback Modal */}
      {snapshotsOpen && (
        <div className="modal-backdrop" onClick={() => setSnapshotsOpen(false)}>
          <div className="modal-panel p-5 max-w-[520px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">配置文件自动备份</h3>
              <button onClick={() => setSnapshotsOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-2 max-h-[360px] overflow-y-auto">
              {snapshots.map((snap) => (
                <div
                  key={snap.id}
                  className="p-3 rounded-[10px] flex items-center justify-between gap-3"
                  style={{ background: 'var(--bg-3)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg">{snap.agentId}</div>
                    <div className="font-mono text-[11.5px] text-fg-tertiary truncate">{snap.filePath}</div>
                  </div>
                  <button
                    onClick={async () => {
                      await ipc.restoreConfigSnapshot(snap.id)
                      onToast('已恢复到该备份版本', 'success')
                      setSnapshotsOpen(false)
                    }}
                    className="btn-secondary !h-7 !px-2.5 text-[12px] shrink-0"
                  >
                    <RotateCcw size={12} />
                    <span>还原</span>
                  </button>
                </div>
              ))}
              {snapshots.length === 0 && (
                <div className="py-8 text-center text-[12.5px] text-fg-tertiary">暂无备份记录</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
