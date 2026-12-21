import React, { useEffect, useMemo, useState } from 'react'
import {
  Download,
  Wrench,
  CheckCircle2,
  AlertCircle,
  History,
  Upload,
  RefreshCw,
  ExternalLink,
  Activity,
  RotateCcw,
  Layers,
  X,
} from 'lucide-react'
import { ipc, type EnvDoctorReport, type ProbeResult } from '@/lib/ipc'
import type {
  AgentProfile,
  ConfigSnapshot,
  DetectedAgentStatus,
  ProviderConfig,
} from '@codedeck/shared/types'

interface AgentsPageProps {
  agents: DetectedAgentStatus[]
  providers: ProviderConfig[]
  onRefreshAgents: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const AgentsPage: React.FC<AgentsPageProps> = ({
  agents,
  providers,
  onRefreshAgents,
  onToast,
}) => {
  const [tierFilter, setTierFilter] = useState<'all' | 'tier1-cli' | 'tier2-gui'>('all')
  const [search, setSearch] = useState('')
  const [useChinaMirror, setUseChinaMirror] = useState(true)
  const [doctor, setDoctor] = useState<EnvDoctorReport | null>(null)
  const [selectedProviderId, setSelectedProviderId] = useState('66code-official')
  const [snapshots, setSnapshots] = useState<ConfigSnapshot[]>([])
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  const [showSnapshots, setShowSnapshots] = useState(false)
  const [showCustomImport, setShowCustomImport] = useState(false)
  const [customJson, setCustomJson] = useState('')
  const [installLogs, setInstallLogs] = useState<{ agentId: string; lines: string[]; done: boolean } | null>(null)
  const [dlProgress, setDlProgress] = useState<Record<string, { percent: number; downloaded: number; total: number }>>({})
  const [installingRt, setInstallingRt] = useState<string | null>(null)
  const [probeMap, setProbeMap] = useState<Record<string, ProbeResult>>({})

  useEffect(() => {
    void ipc.getEnvDoctor().then(setDoctor)
    void ipc.listConfigSnapshots().then(setSnapshots)
    void ipc.listAgentProfiles().then(setProfiles)
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let unlistenProg: (() => void) | null = null
    void ipc
      .listenEvent<{ agentId: string; line: string; done?: boolean }>('agent:install-log', (ev) => {
        setInstallLogs((prev) => ({
          agentId: ev.agentId,
          lines: [...(prev?.agentId === ev.agentId ? prev.lines : []), ev.line].slice(-80),
          done: Boolean(ev.done),
        }))
      })
      .then((fn) => {
        unlisten = fn
      })
    void ipc
      .listenEvent<{ agentId: string; percent: number; downloaded: number; total: number }>(
        'agent:install-progress',
        (ev) => {
          setDlProgress((prev) => ({
            ...prev,
            [ev.agentId]: { percent: ev.percent, downloaded: ev.downloaded, total: ev.total },
          }))
        },
      )
      .then((fn) => {
        unlistenProg = fn
      })
    return () => {
      if (unlisten) unlisten()
      if (unlistenProg) unlistenProg()
    }
  }, [])

  const filtered = useMemo(() => {
    const priorityOrder = [
      'claude-code',
      'codex',
      'gemini-cli',
      'opencode',
      'kimi-code',
      'zcode-cli',
      'dsh',
      'minimax-code',
      'workbuddy',
      'minimax-design',
      'zcode-desktop',
      'cursor-ide',
      'cursor-cli',
    ]
    const rank = (id: string) => {
      const idx = priorityOrder.indexOf(id)
      return idx === -1 ? 999 : idx
    }
    return [...agents]
      .sort((a, b) => rank(a.adapter.id) - rank(b.adapter.id) || a.adapter.name.localeCompare(b.adapter.name))
      .filter((a) => {
        if (tierFilter !== 'all' && a.adapter.tier !== tierFilter) return false
        if (search.trim()) {
          const q = search.toLowerCase()
          return (
            a.adapter.name.toLowerCase().includes(q) ||
            a.adapter.vendor.toLowerCase().includes(q) ||
            a.adapter.id.toLowerCase().includes(q) ||
            a.adapter.description.toLowerCase().includes(q)
          )
        }
        return true
      })
  }, [agents, tierFilter, search])

  const handleDownloadOfficial = async (status: DetectedAgentStatus) => {
    try {
      setInstallLogs({
        agentId: status.adapter.id,
        lines: [`准备获取 ${status.adapter.name} 官方版...`],
        done: false,
      })
      const res = await ipc.installAgentOfficial(status.adapter.id, useChinaMirror)
      if (res.startsWith('OPEN_URL:')) {
        const url = res.replace('OPEN_URL:', '')
        await ipc.openExternal(url)
        onToast(`已打开 ${status.adapter.name} 官方下载页面`, 'info')
        setInstallLogs(null)
      } else if (res.startsWith('DOWNLOADED:')) {
        onToast(`${status.adapter.name} 官方安装包已下载并自动拉起安装向导`, 'success')
      } else {
        onToast(`${status.adapter.name} 官方版安装完成`, 'success')
        await onRefreshAgents()
      }
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleApplyDirect = async (status: DetectedAgentStatus) => {
    try {
      const res = await ipc.applyAgentConfig({
        agentId: status.adapter.id,
        providerId: selectedProviderId,
        model: status.adapter.config.defaultModel,
        useLocalProxy: false,
      })
      onToast(
        `已为 ${status.adapter.name} 写入 Direct 配置（${res.appliedBaseUrl}）并自动备份快照`,
        'success',
      )
      await onRefreshAgents()
      setSnapshots(await ipc.listConfigSnapshots())
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleProbe = async (status: DetectedAgentStatus) => {
    const model = status.adapter.config.defaultModel || 'claude-sonnet-5-5'
    try {
      const res = await ipc.probeAgentConnection({
        providerId: selectedProviderId,
        protocol: status.adapter.config.protocol,
        model,
      })
      setProbeMap((prev) => ({ ...prev, [status.adapter.id]: res }))
      onToast(res.message, res.ok ? 'success' : 'error')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleSwitchProfileMode = async (agentId: string, mode: AgentProfile['mode']) => {
    const profile: AgentProfile = {
      id: `prof-${agentId}-${mode}`,
      agentId,
      name: mode === 'official-oauth' ? '官方订阅独立隔离' : mode === '66code' ? '66code 主力 Key' : 'BYOK 自定义',
      mode,
      providerId: mode === 'official-oauth' ? null : selectedProviderId,
      apiKeyId: null,
      model: null,
      isolatedHomeDir: mode === 'official-oauth' ? `~/.codedeck/profiles/${agentId}-official` : null,
      active: true,
      updatedAt: Math.floor(Date.now() / 1000),
    }
    await ipc.saveAgentProfile(profile)
    setProfiles(await ipc.listAgentProfiles())
    onToast(`已切换 ${agentId} 身份 Profile 为「${profile.name}」`, 'success')
  }

  const handleImportCustom = async () => {
    try {
      const parsed = await ipc.importCustomAdapter(customJson)
      onToast(`已导入自定义 Agent 适配器: ${parsed.name}`, 'success')
      setShowCustomImport(false)
      setCustomJson('')
      await onRefreshAgents()
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1220px] mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">
              Agent 中心 · 官方下载与一键配置
            </h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              内置 {agents.length} 个声明式适配器（Tier 1 CLI 全链路 + Tier 2 桌面端官方直达），自动避开 /v1 与模型别名配置暗坑。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setShowSnapshots(true)} className="btn-secondary">
              <History size={14} />
              <span className="num">配置时光机 ({snapshots.length})</span>
            </button>
            <button onClick={() => setShowCustomImport(true)} className="btn-secondary">
              <Upload size={14} />
              <span>导入 JSON 适配器</span>
            </button>
            <button onClick={() => void onRefreshAgents()} className="btn-secondary">
              <RefreshCw size={14} />
              <span>重新检测</span>
            </button>
          </div>
        </div>

        {/* Environment Doctor + Active Target Provider Bar */}
        <div className="surface-card p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-[12px]">
            <span className="font-medium text-fg flex items-center gap-1.5">
              <Wrench size={14} style={{ color: 'var(--brand)' }} />
              本机环境体检
            </span>
            {[
              { id: 'node' as const, label: 'Node', val: doctor?.nodeVersion },
              { id: 'git' as const, label: 'Git', val: doctor?.gitVersion?.replace('git version ', '') },
              { id: 'python' as const, label: 'Python', val: doctor?.pythonVersion?.replace('Python ', '') },
            ].map((item) => (
              <span
                key={item.label}
                className="badge-pill font-mono num gap-1.5"
                style={{
                  background: item.val ? 'var(--success-soft)' : 'var(--warning-soft)',
                  color: item.val ? 'var(--success-text)' : 'var(--warning-text)',
                }}
              >
                <span>
                  {item.label}: {item.val || '未装'}
                </span>
                {!item.val && (
                  <button
                    onClick={async () => {
                      setInstallingRt(item.id)
                      try {
                        const r = await ipc.installPrerequisite(item.id)
                        if (r.startsWith('OPEN_URL:')) {
                          await ipc.openExternal(r.replace('OPEN_URL:', ''))
                          onToast(`已打开 ${item.label} 官方安装页`, 'info')
                        } else {
                          onToast(`${item.label} 安装完成`, 'success')
                          setDoctor(await ipc.getEnvDoctor())
                        }
                      } catch (err) {
                        onToast(String(err), 'error')
                      } finally {
                        setInstallingRt(null)
                      }
                    }}
                    disabled={installingRt === item.id}
                    className="underline font-sans font-semibold cursor-pointer bg-transparent border-0 p-0 text-inherit"
                  >
                    {installingRt === item.id ? '装中...' : '一键安装'}
                  </button>
                )}
              </span>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[12px] text-fg-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={useChinaMirror}
                onChange={(e) => setUseChinaMirror(e.target.checked)}
              />
              <span>CLI 安装启用 npmmirror 国内合法镜像加速</span>
            </label>
            <select
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(e.target.value)}
              className="input-field !w-[200px] !h-8 text-[12px]"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  注入源：{p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Live Install Stream Console + Direct Binary Download Progress Bar */}
        {installLogs && (
          <div className="surface-card overflow-hidden">
            <div className="px-4 py-2.5 flex items-center justify-between bg-surface-3">
              <span className="text-[12px] font-medium text-fg">
                正在下载 / 安装官方版：{installLogs.agentId}
                {dlProgress[installLogs.agentId] && (
                  <span className="ml-2 font-mono num" style={{ color: 'var(--brand)' }}>
                    {dlProgress[installLogs.agentId].percent}% (
                    {(dlProgress[installLogs.agentId].downloaded / 1048576).toFixed(1)} MB)
                  </span>
                )}
              </span>
              <button onClick={() => setInstallLogs(null)} className="btn-ghost !h-6 !px-2 text-[11px]">
                关闭日志
              </button>
            </div>
            {dlProgress[installLogs.agentId] && (
              <div className="h-1 w-full" style={{ background: 'var(--bg-2)' }}>
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${dlProgress[installLogs.agentId].percent}%`,
                    background: 'var(--brand)',
                  }}
                />
              </div>
            )}
            <pre
              className="p-3.5 m-0 max-h-44 overflow-y-auto font-mono text-[12px] leading-5"
              style={{ background: 'var(--code-bg)', color: 'var(--code-text)' }}
            >
              {installLogs.lines.join('\n')}
            </pre>
          </div>
        )}

        {/* Filter & Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-[9px]" style={{ background: 'var(--bg-2)' }}>
            {(
              [
                ['all', `全部 (${agents.length})`],
                ['tier1-cli', `Tier 1 终端 CLI (${agents.filter((a) => a.adapter.tier === 'tier1-cli').length})`],
                ['tier2-gui', `Tier 2 桌面 GUI (${agents.filter((a) => a.adapter.tier === 'tier2-gui').length})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTierFilter(id)}
                className="px-3 h-7 rounded-[6px] text-[12px] font-medium cursor-pointer transition-colors"
                style={{
                  background: tierFilter === id ? 'var(--select-bg)' : 'transparent',
                  color: tierFilter === id ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 Agent 名称、厂商或标识..."
            className="input-field !w-[280px] !h-9"
          />
        </div>

        {/* Agent Adapter Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filtered.map((item) => {
            const { adapter } = item
            const probe = probeMap[adapter.id]
            const activeProf = profiles.find((p) => p.agentId === adapter.id && p.active)
            return (
              <div key={adapter.id} className="surface-card p-4 flex flex-col justify-between gap-3.5">
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-[14px] font-semibold text-fg">{adapter.name}</h3>
                        <span
                          className="badge-pill"
                          style={{
                            background: adapter.tier === 'tier1-cli' ? 'var(--accent-soft)' : 'var(--neutral-soft)',
                            color: adapter.tier === 'tier1-cli' ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          {adapter.tier === 'tier1-cli' ? 'CLI' : 'GUI'}
                        </span>
                      </div>
                      <div className="text-[11px] text-fg-tertiary mt-0.5">{adapter.vendor}</div>
                    </div>

                    <span
                      className="badge-pill num font-mono"
                      style={{
                        background: item.installed ? 'var(--success-soft)' : 'var(--neutral-soft)',
                        color: item.installed ? 'var(--success-text)' : 'var(--text-tertiary)',
                      }}
                    >
                      {item.installed ? (
                        <>
                          <CheckCircle2 size={11} />
                          {item.version || '已安装'}
                        </>
                      ) : (
                        '未安装'
                      )}
                    </span>
                  </div>

                  <p className="text-[12.5px] text-fg-secondary leading-[19px] mb-2.5">
                    {adapter.description}
                  </p>

                  {item.configuredProvider && (
                    <div className="text-[11.5px] text-fg-tertiary font-mono mb-2">
                      当前接入：{item.configuredProvider}
                    </div>
                  )}

                  {item.doctorIssues.length > 0 && item.installed && (
                    <div
                      className="p-2 rounded-[7px] text-[11.5px] flex items-start gap-1.5 mb-2"
                      style={{ background: 'var(--warning-soft)', color: 'var(--warning-text)' }}
                    >
                      <AlertCircle size={13} className="shrink-0 mt-0.5" />
                      <span>{item.doctorIssues[0]}</span>
                    </div>
                  )}

                  {probe && (
                    <div
                      className="p-2 rounded-[7px] text-[11.5px] font-mono num mb-2"
                      style={{
                        background: probe.ok ? 'var(--success-soft)' : 'var(--danger-soft)',
                        color: probe.ok ? 'var(--success-text)' : 'var(--danger-text)',
                      }}
                    >
                      {probe.message}
                    </div>
                  )}

                  {/* Robust CLI Multi-Profile Switcher */}
                  {adapter.tier === 'tier1-cli' && (
                    <div className="flex items-center gap-1 mt-2">
                      <Layers size={12} className="text-fg-tertiary mr-1" />
                      {(
                        [
                          ['66code', '66code'],
                          ['official-oauth', '官方订阅'],
                          ['byok', 'BYOK'],
                        ] as const
                      ).map(([mode, lbl]) => {
                        const on = (activeProf?.mode || '66code') === mode
                        return (
                          <button
                            key={mode}
                            onClick={() => void handleSwitchProfileMode(adapter.id, mode)}
                            className="px-2 py-0.5 rounded-[5px] text-[11px] cursor-pointer"
                            style={{
                              background: on ? 'var(--select-bg)' : 'var(--bg-3)',
                              color: on ? 'var(--accent-text)' : 'var(--text-tertiary)',
                            }}
                          >
                            {lbl}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Action Footer */}
                <div
                  className="pt-3 flex flex-wrap items-center gap-2"
                  style={{ borderTop: '1px solid var(--border-subtle)' }}
                >
                  <button
                    onClick={() => void handleDownloadOfficial(item)}
                    className={item.installed ? 'btn-secondary !h-8 text-[12px]' : 'btn-primary !h-8 text-[12px]'}
                  >
                    <Download size={13} />
                    <span>{item.installed ? '更新官方版' : '下载官方版'}</span>
                  </button>

                  {adapter.supportsCustomBaseUrl && adapter.config.format !== 'none' && (
                    <button
                      onClick={() => void handleApplyDirect(item)}
                      className={item.installed ? 'btn-primary !h-8 text-[12px]' : 'btn-secondary !h-8 text-[12px]'}
                    >
                      <span>一键写入配置</span>
                    </button>
                  )}

                  {adapter.supportsCustomBaseUrl && (
                    <button
                      onClick={() => void handleProbe(item)}
                      className="btn-ghost !h-8 !px-2 text-[12px]"
                      title="端到端真请求实测"
                    >
                      <Activity size={13} />
                      <span>验活</span>
                    </button>
                  )}

                  <button
                    onClick={() => void ipc.openExternal(adapter.homepage)}
                    className="btn-ghost !h-8 !w-8 !p-0 ml-auto"
                    title="打开官网"
                  >
                    <ExternalLink size={13} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Config Time Machine Modal */}
      {showSnapshots && (
        <div className="modal-backdrop" onClick={() => setShowSnapshots(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-[15px] font-semibold text-fg">配置时光机（写入前自动快照）</h3>
                <p className="text-[12px] text-fg-tertiary">每次修改本机配置文件前均自动留档，可随时无损回滚。</p>
              </div>
              <button onClick={() => setShowSnapshots(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-2 max-h-80 overflow-y-auto">
              {snapshots.map((s) => (
                <div
                  key={s.id}
                  className="p-3 rounded-[9px] flex items-center justify-between gap-3"
                  style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg">
                      {s.agentId} · <span className="text-fg-tertiary text-[12px]">{s.reason}</span>
                    </div>
                    <div className="font-mono text-[11px] text-fg-tertiary truncate">{s.filePath}</div>
                  </div>
                  <button
                    onClick={async () => {
                      const restored = await ipc.restoreConfigSnapshot(s.id)
                      onToast(`已回滚恢复 ${restored}`, 'success')
                      await onRefreshAgents()
                    }}
                    className="btn-secondary !h-8 shrink-0 text-[12px]"
                  >
                    <RotateCcw size={12} />
                    <span>回滚</span>
                  </button>
                </div>
              ))}
              {snapshots.length === 0 && (
                <div className="py-8 text-center text-[12px] text-fg-tertiary">暂无快照记录</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Custom Adapter JSON Modal */}
      {showCustomImport && (
        <div className="modal-backdrop" onClick={() => setShowCustomImport(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">导入自定义 Agent JSON 适配器</h3>
              <button onClick={() => setShowCustomImport(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <p className="text-[12px] text-fg-secondary mb-3">
              粘贴符合 <code>registry/adapters/schema.json</code> 规范的 JSON 清单，无需修改程序即可扩展新 Agent。
            </p>
            <textarea
              value={customJson}
              onChange={(e) => setCustomJson(e.target.value)}
              rows={10}
              placeholder='{"id":"my-agent","name":"My Agent","vendor":"Community","tier":"tier1-cli",...}'
              className="w-full p-3 rounded-[8px] font-mono text-[12px] outline-none"
              style={{ background: 'var(--bg-3)', border: '1px solid var(--border-default)' }}
            />
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowCustomImport(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleImportCustom} className="btn-primary">
                校验并导入
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
