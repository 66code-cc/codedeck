import React, { useEffect, useState } from 'react'
import {
  Search,
  Download,
  ShieldCheck,
  Plus,
  Trash2,
  RefreshCw,
  Github,
  X,
  Check,
  ExternalLink,
  Loader2,
} from 'lucide-react'
import { ipc } from '@/lib/ipc'
import { SecurityScanModal } from '@/components/SecurityScanModal'
import { McpManagerPanel } from '@/components/McpManagerPanel'
import type {
  AssetKind,
  DetectedAgentStatus,
  InstalledAsset,
  PlazaItem,
  PlazaSubcategory,
  SecurityScanReport,
} from '@codedeck/shared/types'

interface PlazaPageProps {
  agents: DetectedAgentStatus[]
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const DEFAULT_SUBCATS: Record<AssetKind, PlazaSubcategory[]> = {
  skill: [
    { id: 'all', label: '全部热门' },
    { id: 'official', label: '官方精选' },
    { id: 'frontend', label: '前端与设计' },
    { id: 'backend', label: '后端与架构' },
    { id: 'testing', label: '测试与排错' },
    { id: 'ai', label: 'AI 与智能体' },
    { id: 'devops', label: '运维与安全' },
    { id: 'docs', label: '文档与效率' },
  ],
  role: [
    { id: 'all', label: '全部角色' },
    { id: 'engineering', label: '工程研发' },
    { id: 'design', label: '设计体验' },
    { id: 'security', label: '安全与质量' },
    { id: 'devops', label: '运维架构' },
    { id: 'product', label: '产品与增长' },
    { id: 'ai-data', label: '数据与 AI' },
  ],
  mcp: [
    { id: 'all', label: '全部 MCP' },
    { id: 'official', label: '官方精选' },
    { id: 'devtools', label: '开发与代码' },
    { id: 'database', label: '数据库' },
    { id: 'browser', label: '浏览器与搜索' },
    { id: 'cloud', label: '云服务与运维' },
    { id: 'productivity', label: '效率与协作' },
  ],
  rule: [
    { id: 'all', label: '全部规范' },
    { id: 'frontend', label: '前端框架' },
    { id: 'backend', label: '后端与系统' },
    { id: 'fullstack', label: '全栈与工程' },
    { id: 'mobile', label: '移动端' },
    { id: 'ai-data', label: '数据与 AI' },
  ],
}

function formatCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(n)
}

export const PlazaPage: React.FC<PlazaPageProps> = ({ agents, onToast }) => {
  const [viewMode, setViewMode] = useState<'discover' | 'mcp-manage' | 'installed'>(() => {
    const p = new URLSearchParams(window.location.search).get('subtab')
    if (p === 'mcp') return 'mcp-manage'
    if (p === 'installed') return 'installed'
    return 'discover'
  })

  // 2-Level Category Navigation: Level 1 (Kind) + Level 2 (Subcategory)
  const [kind, setKind] = useState<AssetKind>('skill')
  const [subcat, setSubcat] = useState('all')
  const [queryInput, setQueryInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [page, setPage] = useState(1)

  const [items, setItems] = useState<PlazaItem[]>([])
  const [subcategories, setSubcategories] = useState<PlazaSubcategory[]>(DEFAULT_SUBCATS.skill)
  const [ecosystemTotal, setEcosystemTotal] = useState(100000)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [plazaLive, setPlazaLive] = useState(false)

  const [installed, setInstalled] = useState<InstalledAsset[]>([])
  const [resolvingSlug, setResolvingSlug] = useState<string | null>(null)

  // Security scan modal before install
  const [scanCandidate, setScanCandidate] = useState<{
    kind: string
    slug: string
    name: string
    description: string
    version: string
    sourceType: string
    sourceUrl?: string
    content: string
    report: SecurityScanReport
  } | null>(null)
  const [targetAgents, setTargetAgents] = useState<string[]>(['claude-code', 'codex', 'antigravity'])

  // GitHub URL quick import
  const [githubModalOpen, setGithubModalOpen] = useState(false)
  const [githubUrl, setGithubUrl] = useState('')

  const syncableAgents = agents
    .filter((a) => a.adapter.assets.skillsDir || a.adapter.assets.mcpConfigPath || a.adapter.assets.rulesFile)
    .map((a) => ({ id: a.adapter.id, name: a.adapter.name }))

  // Debounce remote search
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(queryInput.trim())
      setPage(1)
    }, 320)
    return () => clearTimeout(t)
  }, [queryInput])

  // Load page 1 when kind / subcat / query changes
  useEffect(() => {
    if (viewMode !== 'discover') return
    let cancelled = false
    const run = async () => {
      setLoading(true)
      try {
        const res = await ipc.fetchPlazaItems({
          kind,
          subcat,
          q: debouncedQuery,
          page: 1,
          limit: 24,
        })
        if (cancelled) return
        setItems(res.items)
        setPlazaLive(res.live)
        setEcosystemTotal(res.ecosystemTotal)
        setHasMore(res.hasMore)
        setSubcategories(res.subcategories.length > 0 ? res.subcategories : DEFAULT_SUBCATS[kind])
        setPage(1)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [viewMode, kind, subcat, debouncedQuery])

  const loadInstalled = async () => {
    setInstalled(await ipc.listInstalledAssets())
  }

  useEffect(() => {
    void loadInstalled()
  }, [])

  const handleLoadMore = async () => {
    const nextPage = page + 1
    setLoadingMore(true)
    try {
      const res = await ipc.fetchPlazaItems({
        kind,
        subcat,
        q: debouncedQuery,
        page: nextPage,
        limit: 24,
      })
      setItems((prev) => {
        const seen = new Set(prev.map((p) => p.slug))
        return [...prev, ...res.items.filter((i) => !seen.has(i.slug))]
      })
      setHasMore(res.hasMore)
      setPage(nextPage)
    } finally {
      setLoadingMore(false)
    }
  }

  const handleSwitchKind = (nextKind: AssetKind) => {
    setViewMode('discover')
    setKind(nextKind)
    setSubcat('all')
    setSubcategories(DEFAULT_SUBCATS[nextKind])
    setPage(1)
  }

  const openSecurityInstall = async (item: PlazaItem) => {
    setResolvingSlug(item.slug)
    try {
      const fallback = String(item.installSpec?.content || item.descriptionMd || '')
      const content = await ipc.resolvePlazaAssetContent(item.installSpec || {}, fallback)
      const report = await ipc.scanAssetSecurity(
        item.kind === 'mcp' ? 'mcp.json' : 'SKILL.md',
        content,
      )
      setTargetAgents(
        item.compatAgents.length > 0 ? item.compatAgents.slice(0, 4) : ['claude-code', 'codex'],
      )
      setScanCandidate({
        kind: item.kind,
        slug: item.slug,
        name: item.title,
        description: item.summary,
        version: 'latest',
        sourceType: item.sourceType === 'online' ? 'plaza' : item.sourceType,
        sourceUrl: item.sourceUrl,
        content,
        report,
      })
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setResolvingSlug(null)
    }
  }

  const handleConfirmInstall = async (allowOverride: boolean) => {
    if (!scanCandidate) return
    try {
      const outcome = await ipc.installAsset({
        kind: scanCandidate.kind,
        slug: scanCandidate.slug,
        name: scanCandidate.name,
        description: scanCandidate.description,
        version: scanCandidate.version,
        sourceType: scanCandidate.sourceType,
        sourceUrl: scanCandidate.sourceUrl,
        content: scanCandidate.content,
        targetAgents,
        allowCautionOverride: allowOverride,
      })
      if (!outcome.installed) {
        onToast('安全体检拦截了此项安装', 'error')
        return
      }
      setScanCandidate(null)
      await loadInstalled()
      onToast(`已安全安装并同步到 ${outcome.syncedPaths.length} 个工具`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleFetchGithub = async () => {
    if (!githubUrl.trim()) return
    try {
      const res = await ipc.fetchGithubAsset(githubUrl.trim())
      const slug = githubUrl
        .trim()
        .replace(/^https?:\/\/github\.com\//, '')
        .replace(/[^a-zA-Z0-9-]+/g, '-')
        .toLowerCase()
        .slice(0, 40)
      setGithubModalOpen(false)
      setGithubUrl('')
      setScanCandidate({
        kind: 'skill',
        slug: slug || 'github-skill',
        name: `GitHub · ${slug}`,
        description: `导入自 ${res.resolvedUrl}`,
        version: 'main',
        sourceType: 'github',
        sourceUrl: res.resolvedUrl,
        content: res.content,
        report: res.scanReport,
      })
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const level1Tabs: Array<{ id: AssetKind; label: string; countHint: string }> = [
    { id: 'skill', label: 'Skills 技能', countHint: '10万+' },
    { id: 'role', label: '角色卡 Roles', countHint: '300+' },
    { id: 'mcp', label: 'MCP 服务', countHint: '4,000+' },
    { id: 'rule', label: '规范 Rules', countHint: '200+' },
  ]

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1200px] mx-auto flex flex-col gap-4">
        {/* Clean Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-[20px] font-semibold tracking-tight text-fg">技能广场与 MCP</h1>
              <span
                className="badge-pill"
                style={{
                  background: plazaLive ? 'var(--success-soft)' : 'var(--neutral-soft)',
                  color: plazaLive ? 'var(--success-text)' : 'var(--text-tertiary)',
                }}
              >
                {plazaLive ? `全网聚合 · ${formatCount(ecosystemTotal)}+` : '离线缓存'}
              </span>
            </div>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              实时聚合 skills.sh、官方 MCP Registry 与开源角色/规范库，安全体检后一键同步。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={() => setGithubModalOpen(true)} className="btn-secondary !h-8 text-[12.5px]">
              <Github size={13} />
              <span>GitHub 导入</span>
            </button>
            <button
              onClick={() => setViewMode(viewMode === 'mcp-manage' ? 'discover' : 'mcp-manage')}
              className={viewMode === 'mcp-manage' ? 'btn-primary !h-8 text-[12.5px]' : 'btn-secondary !h-8 text-[12.5px]'}
            >
              <span>MCP 管理</span>
            </button>
            <button
              onClick={() => setViewMode(viewMode === 'installed' ? 'discover' : 'installed')}
              className={viewMode === 'installed' ? 'btn-primary !h-8 text-[12.5px]' : 'btn-ghost !h-8 text-[12.5px]'}
            >
              <span>已安装 ({installed.length})</span>
            </button>
          </div>
        </div>

        {/* Level 1 Category Bar + Full-Ecosystem Search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-[10px]" style={{ background: 'var(--bg-2)' }}>
            {level1Tabs.map((tab) => {
              const active = viewMode === 'discover' && kind === tab.id
              return (
                <button
                  key={tab.id}
                  onClick={() => handleSwitchKind(tab.id)}
                  className="px-3.5 h-8 rounded-[7px] text-[12.5px] font-medium cursor-pointer flex items-center gap-1.5 transition-colors"
                  style={{
                    background: active ? 'var(--select-bg)' : 'transparent',
                    color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono num text-[11px] opacity-75">{tab.countHint}</span>
                </button>
              )
            })}
          </div>

          {viewMode === 'discover' && (
            <div className="relative w-[280px]">
              <Search size={13} className="absolute left-3 top-2.5 text-fg-tertiary" />
              <input
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="全网搜索技能、角色、MCP（如 react / postgres）..."
                className="input-field !h-8 !pl-8 text-[12.5px]"
              />
            </div>
          )}
        </div>

        {/* Level 2 Subcategory Filter Strip */}
        {viewMode === 'discover' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {subcategories.map((sc) => {
              const active = subcat === sc.id
              return (
                <button
                  key={sc.id}
                  onClick={() => {
                    setSubcat(sc.id)
                    setPage(1)
                  }}
                  className="px-3 h-7 rounded-full text-[12px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--brand)' : 'var(--bg-2)',
                    color: active ? 'var(--text-on-accent)' : 'var(--text-secondary)',
                    border: `1px solid ${active ? 'transparent' : 'var(--border-subtle)'}`,
                  }}
                >
                  {sc.label}
                </button>
              )
            })}
          </div>
        )}

        {/* Main Content */}
        {viewMode === 'mcp-manage' ? (
          <McpManagerPanel agents={agents} onToast={onToast} />
        ) : viewMode === 'installed' ? (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex items-center justify-between"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">本机已安装资产</span>
              <button onClick={() => void loadInstalled()} className="btn-ghost !h-7 text-[12px]">
                <RefreshCw size={12} />
                <span>刷新</span>
              </button>
            </div>
            <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {installed.map((asset) => (
                <div key={asset.uuid} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="badge-pill uppercase font-mono" style={{ background: 'var(--bg-4)' }}>
                        {asset.kind}
                      </span>
                      <span className="text-[13.5px] font-medium text-fg truncate">{asset.name}</span>
                    </div>
                    <div className="text-[12px] text-fg-tertiary mt-0.5 truncate">
                      已同步：{asset.syncedAgents.join(', ') || '仅本地保存'}
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      await ipc.deleteInstalledAsset(asset.slug)
                      await loadInstalled()
                      onToast('已移除资产', 'info')
                    }}
                    className="btn-ghost !h-8 !w-8 !p-0 shrink-0"
                    title="卸载"
                  >
                    <Trash2 size={14} style={{ color: 'var(--danger-text)' }} />
                  </button>
                </div>
              ))}
              {installed.length === 0 && (
                <div className="py-12 text-center text-[13px] text-fg-tertiary">暂未安装任何技能或角色</div>
              )}
            </div>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="surface-card p-4 h-[176px] flex flex-col justify-between animate-pulse">
                <div className="flex flex-col gap-2.5">
                  <div className="h-4 w-28 rounded bg-surface-3" />
                  <div className="h-4 w-3/4 rounded bg-surface-3" />
                  <div className="h-3 w-full rounded bg-surface-3" />
                </div>
                <div className="h-8 w-full rounded bg-surface-3" />
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {items.map((item) => {
                const isInstalled = installed.some((a) => a.slug === item.slug)
                const isResolving = resolvingSlug === item.slug
                return (
                  <div key={item.id} className="surface-card card-lift p-4 flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span
                          className="badge-pill font-mono"
                          style={{ background: 'var(--bg-4)', color: 'var(--text-secondary)' }}
                        >
                          {item.sourceBadge || item.sourceType}
                        </span>
                        <span className="font-mono num text-[11.5px] text-fg-tertiary">
                          {item.installCount > 0 ? `${formatCount(item.installCount)} 安装` : '官方收录'}
                        </span>
                      </div>

                      <h3 className="text-[14.5px] font-semibold text-fg line-clamp-1">{item.title}</h3>
                      <div className="text-[11.5px] text-fg-tertiary mt-0.5 truncate">{item.authorName}</div>
                      <p className="text-[12.5px] text-fg-secondary mt-2 line-clamp-2">{item.summary}</p>
                    </div>

                    <div
                      className="pt-2.5 flex items-center justify-between gap-2"
                      style={{ borderTop: '1px solid var(--border-subtle)' }}
                    >
                      <button
                        onClick={() => void ipc.openExternal(item.sourceUrl)}
                        className="btn-ghost !h-7 !px-2 text-[12px]"
                        title="查看源仓库"
                      >
                        <ExternalLink size={12} />
                        <span>源地址</span>
                      </button>

                      <button
                        onClick={() => void openSecurityInstall(item)}
                        disabled={isResolving}
                        className={isInstalled ? 'btn-secondary !h-8 text-[12px]' : 'btn-primary !h-8 text-[12px]'}
                      >
                        {isResolving ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : isInstalled ? (
                          <Check size={13} />
                        ) : (
                          <Download size={13} />
                        )}
                        <span>{isResolving ? '拉取中...' : isInstalled ? '重新同步' : '安全安装'}</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>

            {items.length === 0 && !loading && (
              <div className="surface-card py-12 text-center text-[13px] text-fg-tertiary">
                未找到匹配项，试试更换英文关键词（如 react、python、postgres）
              </div>
            )}

            {hasMore && (
              <div className="flex justify-center pt-2">
                <button onClick={() => void handleLoadMore()} disabled={loadingMore} className="btn-secondary !px-6">
                  {loadingMore ? '加载中...' : '加载更多'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Mandatory Local Security Scan Gate Modal */}
      {scanCandidate && (
        <SecurityScanModal
          open={true}
          title={scanCandidate.name}
          report={scanCandidate.report}
          targetAgents={targetAgents}
          availableAgents={syncableAgents}
          onToggleAgent={(id) =>
            setTargetAgents((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
          }
          onConfirm={handleConfirmInstall}
          onCancel={() => setScanCandidate(null)}
        />
      )}

      {/* Quick GitHub Import Modal */}
      {githubModalOpen && (
        <div className="modal-backdrop" onClick={() => setGithubModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[460px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg flex items-center gap-2">
                <ShieldCheck size={15} style={{ color: 'var(--brand)' }} />
                从 GitHub 导入技能或规范
              </h3>
              <button onClick={() => setGithubModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <input
              value={githubUrl}
              onChange={(e) => setGithubUrl(e.target.value)}
              placeholder="输入 GitHub 仓库或文件链接，如 owner/repo"
              className="input-field font-mono text-[12.5px]"
            />
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setGithubModalOpen(false)} className="btn-secondary">取消</button>
              <button onClick={() => void handleFetchGithub()} className="btn-primary">
                <Plus size={14} />
                <span>拉取并安全体检</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
