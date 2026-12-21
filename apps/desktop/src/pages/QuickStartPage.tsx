import React, { useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  Circle,
  Download,
  KeyRound,
  Play,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  Wrench,
  ArrowRight,
  ExternalLink,
  AlertCircle,
} from 'lucide-react'
import { ipc, type AuthState, type EnvDoctorReport } from '@/lib/ipc'
import type { NavTab } from '@/components/Sidebar'
import type { AppUpdateInfo, DetectedAgentStatus, ProviderConfig } from '@codedeck/shared/types'

interface QuickStartPageProps {
  auth: AuthState | null
  agents: DetectedAgentStatus[]
  providers: ProviderConfig[]
  updateInfo: AppUpdateInfo | null
  onNavigate: (tab: NavTab) => void
  onRefreshAll: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const FEATURED_AGENT_IDS = [
  'claude-code',
  'codex',
  'cursor-ide',
  'kimi-code',
  'opencode',
  'workbuddy',
]

export const QuickStartPage: React.FC<QuickStartPageProps> = ({
  auth,
  agents,
  providers,
  updateInfo,
  onNavigate,
  onRefreshAll,
  onToast,
}) => {
  const [doctor, setDoctor] = useState<EnvDoctorReport | null>(null)
  const [quickKeyMode, setQuickKeyMode] = useState<'66code' | 'byok'>('66code')
  const [byokName, setByokName] = useState('自定义中转 / 官方 Key')
  const [byokUrl, setByokUrl] = useState('https://api.66code.cc/v1')
  const [byokKey, setByokKey] = useState('')
  const [byokFormat, setByokFormat] = useState<'auto' | 'openai-chat' | 'anthropic'>('auto')
  const [savingKey, setSavingKey] = useState(false)

  const [useChinaMirror, setUseChinaMirror] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [dlProgress, setDlProgress] = useState<Record<string, number>>({})
  const [configuringAll, setConfiguringAll] = useState(false)
  const [updatingApp, setUpdatingApp] = useState(false)

  useEffect(() => {
    void ipc.getEnvDoctor().then(setDoctor)
    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<{ agentId: string; percent: number }>('agent:install-progress', (ev) => {
        setDlProgress((prev) => ({ ...prev, [ev.agentId]: ev.percent }))
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      if (unlisten) unlisten()
    }
  }, [])

  const hasValidKey = useMemo(
    () =>
      Boolean(auth?.loggedIn) ||
      providers.some((p) => p.apiKeyMasked && p.apiKeyMasked.trim().length > 0),
    [auth, providers],
  )

  const installedCliAgents = useMemo(
    () => agents.filter((a) => a.adapter.tier === 'tier1-cli' && a.installed),
    [agents],
  )

  const configuredCount = useMemo(
    () => agents.filter((a) => Boolean(a.configuredProvider)).length,
    [agents],
  )

  const featuredAgents = useMemo(() => {
    const map = new Map(agents.map((a) => [a.adapter.id, a]))
    return FEATURED_AGENT_IDS.map((id) => map.get(id)).filter(Boolean) as DetectedAgentStatus[]
  }, [agents])

  const activeProviderId = useMemo(() => {
    if (auth?.loggedIn) return '66code-official'
    const firstWithKey = providers.find((p) => p.apiKeyMasked && p.apiKeyMasked.trim().length > 0)
    return firstWithKey?.id || '66code-official'
  }, [auth, providers])

  const handleSaveQuickKey = async () => {
    if (!byokKey.trim() || !byokUrl.trim()) {
      onToast('请填写接口地址和 API Key', 'error')
      return
    }
    setSavingKey(true)
    try {
      const id = byokUrl.includes('66code.cc') ? '66code-official' : `byok-${Date.now()}`
      await ipc.saveProvider({
        id,
        name: byokUrl.includes('66code.cc') ? '66code (主力直连)' : byokName.trim() || '自定义供应商',
        kind: byokUrl.includes('66code.cc') ? '66code' : byokFormat === 'anthropic' ? 'anthropic' : 'openai',
        apiFormat: byokFormat,
        baseUrl: byokUrl.trim(),
        apiKey: byokKey.trim(),
        priority: 1,
      })
      setByokKey('')
      await onRefreshAll()
      onToast('密钥已安全存入系统密钥链，可以直接配置工具了', 'success')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSavingKey(false)
    }
  }

  const handleInstallRuntime = async (runtime: 'node' | 'git') => {
    setBusyId(`rt-${runtime}`)
    try {
      const res = await ipc.installPrerequisite(runtime)
      if (res.startsWith('OPEN_URL:')) {
        await ipc.openExternal(res.replace('OPEN_URL:', ''))
        onToast(`已为你打开 ${runtime === 'node' ? 'Node.js' : 'Git'} 官方安装页`, 'info')
      } else {
        onToast(`${runtime === 'node' ? 'Node.js' : 'Git'} 安装完成，建议重启客户端生效`, 'success')
        setDoctor(await ipc.getEnvDoctor())
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleInstallAgent = async (item: DetectedAgentStatus) => {
    setBusyId(item.adapter.id)
    try {
      const res = await ipc.installAgentOfficial(item.adapter.id, useChinaMirror)
      if (res.startsWith('OPEN_URL:')) {
        await ipc.openExternal(res.replace('OPEN_URL:', ''))
        onToast(`已打开 ${item.adapter.name} 官方下载页`, 'info')
      } else if (res.startsWith('DOWNLOADED:')) {
        onToast(`${item.adapter.name} 官方安装包已下载并自动启动安装向导`, 'success')
      } else {
        onToast(`${item.adapter.name} 官方版安装完成`, 'success')
        await onRefreshAll()
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleConfigureAllInstalled = async () => {
    if (!hasValidKey) {
      onToast('请先在第 1 步登录 66code 或填入 API Key', 'error')
      return
    }
    if (installedCliAgents.length === 0) {
      onToast('本机尚未检测到已安装的 CLI 工具，请先在第 2 步安装一个', 'error')
      return
    }
    setConfiguringAll(true)
    let okCount = 0
    for (const item of installedCliAgents) {
      if (item.adapter.config.format === 'none') continue
      try {
        await ipc.applyAgentConfig({
          agentId: item.adapter.id,
          providerId: activeProviderId,
          model: item.adapter.config.defaultModel,
          useLocalProxy: false,
        })
        okCount += 1
      } catch {
        // continue remaining tools
      }
    }
    setConfiguringAll(false)
    await onRefreshAll()
    onToast(`已为 ${okCount} 个已安装工具写入防踩坑配置（原配置均已自动备份）`, 'success')
  }

  const handleDownloadUpdate = async () => {
    if (!updateInfo) return
    if (updateInfo.assetUrl && updateInfo.assetName) {
      setUpdatingApp(true)
      try {
        await ipc.downloadInstallUpdate(updateInfo.assetUrl, updateInfo.assetName)
        onToast('新版安装程序已下载并自动拉起', 'success')
      } catch (err) {
        onToast(String(err), 'error')
      } finally {
        setUpdatingApp(false)
      }
    } else {
      await ipc.openExternal(updateInfo.releaseUrl)
    }
  }

  const step1Done = hasValidKey
  const step2Done = installedCliAgents.length > 0
  const step3Done = configuredCount > 0

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1120px] mx-auto flex flex-col gap-5">
        {/* Update Banner (only shown if newer GitHub Release exists) */}
        {updateInfo?.hasUpdate && (
          <div
            className="p-3.5 rounded-[12px] flex flex-wrap items-center justify-between gap-3"
            style={{ background: 'var(--brand-soft)', border: '1px solid var(--brand)' }}
          >
            <div className="flex items-center gap-2.5 text-[13px]">
              <Sparkles size={15} style={{ color: 'var(--brand)' }} />
              <span className="font-medium text-fg">
                发现新版本 <code className="font-mono">v{updateInfo.latestVersion}</code>（当前 v{updateInfo.currentVersion}）
              </span>
            </div>
            <button onClick={handleDownloadUpdate} disabled={updatingApp} className="btn-primary !h-8">
              <Download size={13} />
              <span>{updatingApp ? '正在下载...' : '一键下载并更新'}</span>
            </button>
          </div>
        )}

        {/* Calm, Jargon-Free Hero Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-[22px] font-semibold tracking-tight text-fg">
                3 步配好你的 AI 编程工具
              </h1>
              <span
                className="badge-pill font-mono num"
                style={{ background: 'var(--neutral-soft)', color: 'var(--text-secondary)' }}
              >
                v0.1.0 Preview
              </span>
            </div>
            <p className="text-[13.5px] text-fg-secondary mt-1">
              不用手改 JSON/TOML、不用记 <code className="font-mono">/v1</code> 暗坑——填好密钥、装好官方工具、一键配通即可开用。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => void onRefreshAll()} className="btn-secondary">
              <RefreshCw size={14} />
              <span>重新体检</span>
            </button>
            <button onClick={() => onNavigate('workspace')} className="btn-primary">
              <Rocket size={14} />
              <span>进入调度工作台</span>
            </button>
          </div>
        </div>

        {/* 3-Step Visual Progress Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            { num: '01', title: '登录或填入 API Key', done: step1Done, sub: step1Done ? '密钥已就绪' : '支持 66code 或任意平台 Key' },
            { num: '02', title: '下载官方 AI 工具', done: step2Done, sub: step2Done ? `本机已装 ${installedCliAgents.length} 个 CLI` : '点一下直接下载安装官方版' },
            { num: '03', title: '一键写入防坑配置', done: step3Done, sub: step3Done ? `已配置 ${configuredCount} 个工具` : '自动备份原配置，随时回滚' },
          ].map((s) => (
            <div
              key={s.num}
              className="surface-card p-4 flex items-center gap-3.5"
              style={{ borderColor: s.done ? 'var(--success)' : undefined }}
            >
              {s.done ? (
                <CheckCircle2 size={20} style={{ color: 'var(--success-text)' }} className="shrink-0" />
              ) : (
                <Circle size={20} className="text-fg-tertiary shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-fg flex items-center gap-2">
                  <span className="font-mono num text-[11.5px] text-fg-tertiary">{s.num}</span>
                  <span className="truncate">{s.title}</span>
                </div>
                <div className="text-[12px] text-fg-secondary mt-0.5 truncate">{s.sub}</div>
              </div>
            </div>
          ))}
        </div>

        {/* Step 1 Card: Key / Account */}
        <section className="surface-card p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <KeyRound size={16} style={{ color: 'var(--brand)' }} />
              <h2 className="text-[15px] font-semibold text-fg">第 1 步 · 绑定你的 API 密钥</h2>
              {step1Done && (
                <span className="badge-pill" style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}>
                  已完成
                </span>
              )}
            </div>
            <div className="flex gap-1.5">
              <button
                onClick={() => setQuickKeyMode('66code')}
                className={quickKeyMode === '66code' ? 'btn-primary !h-7 text-[12px]' : 'btn-secondary !h-7 text-[12px]'}
              >
                66code 账号（推荐）
              </button>
              <button
                onClick={() => setQuickKeyMode('byok')}
                className={quickKeyMode === 'byok' ? 'btn-primary !h-7 text-[12px]' : 'btn-secondary !h-7 text-[12px]'}
              >
                直接填任意 API Key
              </button>
            </div>
          </div>

          {quickKeyMode === '66code' ? (
            <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-[10px]" style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}>
              <div>
                {auth?.loggedIn ? (
                  <>
                    <div className="text-[14px] font-medium text-fg flex items-center gap-2">
                      <ShieldCheck size={15} style={{ color: 'var(--success-text)' }} />
                      已登录 {auth.user?.username || auth.user?.email}，当前余额{' '}
                      <span className="font-mono num" style={{ color: 'var(--brand)' }}>
                        ¥{(auth.user?.balance ?? 0).toFixed(2)}
                      </span>
                    </div>
                    <div className="text-[12.5px] text-fg-secondary mt-1">
                      已自动关联 66code 主力 Key，后续配置任何工具都不需要手动复制粘贴密钥。
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-[14px] font-medium text-fg">登录 66code，自动同步余额、Key 与全部 148 个模型价目</div>
                    <div className="text-[12.5px] text-fg-secondary mt-1">
                      支持邮箱密码、GitHub 或 Google 一键登录；密钥仅保存在你的电脑系统密钥链。
                    </div>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button onClick={() => onNavigate('account')} className="btn-primary">
                  <span>{auth?.loggedIn ? '管理 Key 与充值' : '去登录 66code'}</span>
                  <ArrowRight size={14} />
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 rounded-[10px]" style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}>
              <div className="md:col-span-3">
                <label className="block text-[12px] text-fg-secondary mb-1">名称</label>
                <input value={byokName} onChange={(e) => setByokName(e.target.value)} className="input-field" placeholder="如 DeepSeek / 66code" />
              </div>
              <div className="md:col-span-3">
                <label className="block text-[12px] text-fg-secondary mb-1">接口地址 (Base URL)</label>
                <input value={byokUrl} onChange={(e) => setByokUrl(e.target.value)} className="input-field font-mono" placeholder="https://api.66code.cc/v1" />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[12px] text-fg-secondary mb-1">接口协议</label>
                <select value={byokFormat} onChange={(e) => setByokFormat(e.target.value as 'auto' | 'openai-chat' | 'anthropic')} className="input-field">
                  <option value="auto">自动识别</option>
                  <option value="openai-chat">OpenAI 兼容</option>
                  <option value="anthropic">Anthropic 原生</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[12px] text-fg-secondary mb-1">API Key</label>
                <input type="password" value={byokKey} onChange={(e) => setByokKey(e.target.value)} className="input-field font-mono" placeholder="sk-..." />
              </div>
              <div className="md:col-span-2 flex items-end">
                <button onClick={handleSaveQuickKey} disabled={savingKey} className="btn-primary w-full justify-center">
                  {savingKey ? '保存中...' : '保存密钥'}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Step 2 Card: Prerequisites + Popular Official Downloads */}
        <section className="surface-card p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Download size={16} style={{ color: 'var(--brand)' }} />
              <h2 className="text-[15px] font-semibold text-fg">第 2 步 · 一键安装你常用的官方 AI 工具</h2>
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-[12.5px] text-fg-secondary cursor-pointer">
                <input type="checkbox" checked={useChinaMirror} onChange={(e) => setUseChinaMirror(e.target.checked)} />
                <span>使用国内合法 npm 镜像加速</span>
              </label>
              <button onClick={() => onNavigate('agents')} className="btn-secondary !h-8 text-[12.5px]">
                <span>查看全部 {agents.length} 款工具</span>
                <ArrowRight size={13} />
              </button>
            </div>
          </div>

          {/* Beginner-friendly Missing Runtime Auto-Fix */}
          {doctor && (!doctor.nodeVersion || !doctor.gitVersion) && (
            <div
              className="p-3.5 rounded-[10px] flex flex-wrap items-center justify-between gap-3"
              style={{ background: 'var(--warning-soft)', border: '1px solid var(--warning)' }}
            >
              <div className="flex items-center gap-2 text-[12.5px]" style={{ color: 'var(--warning-text)' }}>
                <AlertCircle size={15} />
                <span>
                  检测到本机缺少基础运行环境（安装 Claude Code / Codex 等工具需要它），点一下即可自动装好：
                </span>
              </div>
              <div className="flex items-center gap-2">
                {!doctor.nodeVersion && (
                  <button
                    onClick={() => void handleInstallRuntime('node')}
                    disabled={busyId === 'rt-node'}
                    className="btn-primary !h-7 text-[12px]"
                  >
                    {busyId === 'rt-node' ? '安装中...' : '一键安装 Node.js'}
                  </button>
                )}
                {!doctor.gitVersion && (
                  <button
                    onClick={() => void handleInstallRuntime('git')}
                    disabled={busyId === 'rt-git'}
                    className="btn-secondary !h-7 text-[12px]"
                  >
                    {busyId === 'rt-git' ? '安装中...' : '一键安装 Git'}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {featuredAgents.map((item) => {
              const pct = dlProgress[item.adapter.id]
              const isBusy = busyId === item.adapter.id
              const isWebOnly =
                item.adapter.tier === 'tier2-gui' &&
                !item.adapter.install.directDownloadWindows &&
                !item.adapter.install.windowsCommand &&
                !item.adapter.install.command &&
                item.adapter.install.kind !== 'github-release'
              return (
                <div
                  key={item.adapter.id}
                  className="p-3.5 rounded-[10px] flex flex-col justify-between gap-3"
                  style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-fg truncate">{item.adapter.name}</span>
                      <span
                        className="badge-pill shrink-0"
                        style={{
                          background: item.installed ? 'var(--success-soft)' : 'var(--neutral-soft)',
                          color: item.installed ? 'var(--success-text)' : 'var(--text-tertiary)',
                        }}
                      >
                        {item.installed ? '已安装' : '未安装'}
                      </span>
                    </div>
                    <p className="text-[12px] text-fg-secondary mt-1 line-clamp-2">{item.adapter.description}</p>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-fg-tertiary truncate">
                      {item.version || item.adapter.vendor}
                    </span>
                    <button
                      onClick={() => void handleInstallAgent(item)}
                      disabled={isBusy}
                      className={item.installed ? 'btn-secondary !h-7 !px-2.5 text-[12px]' : 'btn-primary !h-7 !px-2.5 text-[12px]'}
                    >
                      {isWebOnly ? <ExternalLink size={12} /> : <Download size={12} />}
                      <span>
                        {isBusy
                          ? pct !== undefined
                            ? `下载 ${pct}%`
                            : '安装中...'
                          : item.installed
                            ? '更新/重装'
                            : isWebOnly
                              ? '官网下载'
                              : '一键安装'}
                      </span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        {/* Step 3 Card: 1-Click Auto Configure & Launch */}
        <section className="surface-card p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <Wrench size={16} style={{ color: 'var(--brand)' }} />
              <h2 className="text-[15px] font-semibold text-fg">第 3 步 · 一键配好所有已装工具并直接开始</h2>
            </div>
            <p className="text-[12.5px] text-fg-secondary mt-1">
              自动写入正确接口地址与推荐模型（自动去除 Claude Code 多余 <code className="font-mono">/v1</code>、规避 Codex 旧模型 503），写入前自动备份原配置文件。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              onClick={handleConfigureAllInstalled}
              disabled={configuringAll}
              className="btn-primary"
            >
              <Play size={14} />
              <span>{configuringAll ? '正在配置...' : `一键配置全部已装工具 (${installedCliAgents.length})`}</span>
            </button>
            <button onClick={() => onNavigate('plaza')} className="btn-secondary">
              <span>去广场装技能与 MCP</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
