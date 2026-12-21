import React, { useEffect, useState } from 'react'
import {
  Search,
  Heart,
  Star,
  Download,
  ShieldCheck,
  Plus,
  Trash2,
  RefreshCw,
  Github,
  MessageSquare,
  Sparkles,
  X,
  Check,
} from 'lucide-react'
import { ipc } from '@/lib/ipc'
import { SecurityScanModal } from '@/components/SecurityScanModal'
import { McpManagerPanel } from '@/components/McpManagerPanel'
import type {
  DetectedAgentStatus,
  InstalledAsset,
  PlazaItem,
  PlazaReview,
  SecurityScanReport,
} from '@codedeck/shared/types'

interface PlazaPageProps {
  agents: DetectedAgentStatus[]
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const PlazaPage: React.FC<PlazaPageProps> = ({ agents, onToast }) => {
  const [subTab, setSubTab] = useState<'plaza' | 'mcp' | 'installed'>(() => {
    const p = new URLSearchParams(window.location.search).get('subtab')
    return p === 'mcp' || p === 'installed' ? p : 'plaza'
  })
  const [kindFilter, setKindFilter] = useState<'all' | 'skill' | 'role' | 'mcp' | 'rule'>('all')
  const [query, setQuery] = useState('')
  const [plazaItems, setPlazaItems] = useState<PlazaItem[]>([])
  const [plazaLoading, setPlazaLoading] = useState(true)
  const [plazaLive, setPlazaLive] = useState(false)
  const [installed, setInstalled] = useState<InstalledAsset[]>([])
  const [likedSlugs, setLikedSlugs] = useState<Set<string>>(new Set())
  const [favSlugs, setFavSlugs] = useState<Set<string>>(new Set())

  // Detail / Reviews drawer
  const [detailItem, setDetailItem] = useState<PlazaItem | null>(null)
  const [reviews, setReviews] = useState<PlazaReview[]>([])
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewText, setReviewText] = useState('')

  // Pre-install security scan modal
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
  const [targetAgents, setTargetAgents] = useState<string[]>(['claude-code', 'codex', 'opencode'])

  // Import GitHub URL / Community Submission modals
  const [githubModalOpen, setGithubModalOpen] = useState(false)
  const [githubUrl, setGithubUrl] = useState('')
  const [submitModalOpen, setSubmitModalOpen] = useState(false)
  const [subTitle, setSubTitle] = useState('')
  const [subKind, setSubKind] = useState<'skill' | 'role' | 'mcp' | 'rule'>('skill')
  const [subSummary, setSubSummary] = useState('')
  const [subContent, setSubContent] = useState('')

  const syncableAgents = agents
    .filter((a) => a.adapter.assets.skillsDir || a.adapter.assets.mcpConfigPath || a.adapter.assets.rulesFile)
    .map((a) => ({ id: a.adapter.id, name: a.adapter.name }))

  const loadPlaza = async () => {
    setPlazaLoading(true)
    try {
      const res = await ipc.fetchPlazaItems({ kind: kindFilter, q: query })
      setPlazaItems(res.items)
      setPlazaLive(res.live)
    } finally {
      setPlazaLoading(false)
    }
  }

  const loadInstalled = async () => {
    setInstalled(await ipc.listInstalledAssets())
  }

  useEffect(() => {
    void loadPlaza()
  }, [kindFilter, query])

  useEffect(() => {
    void loadInstalled()
  }, [])

  const openSecurityInstall = async (item: PlazaItem) => {
    const content = String(item.installSpec?.content || item.descriptionMd || '')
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
      version: '0.1.0',
      sourceType: 'plaza',
      sourceUrl: item.sourceUrl,
      content,
      report,
    })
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
        onToast('安全扫描拦截了此次安装', 'error')
        return
      }
      void ipc.submitPlazaAction(`/api/v1/plaza/items/${scanCandidate.slug}/install`)
      setScanCandidate(null)
      await loadInstalled()
      onToast(`已安全安装并同步到 ${outcome.syncedPaths.length} 个本地目标路径`, 'success')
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

  const handleSubmitCommunity = async () => {
    if (!subTitle.trim() || !subContent.trim()) {
      onToast('请填写标题与内容', 'error')
      return
    }
    const scan = await ipc.scanAssetSecurity('SKILL.md', subContent)
    if (scan.verdict === 'blocked') {
      onToast(`投稿内容未通过静态安全预检（命中 ${scan.findings.length} 条高危规则）`, 'error')
      return
    }
    const res = await ipc.submitPlazaAction('/api/v1/plaza/submissions', {
      title: subTitle.trim(),
      kind: subKind,
      summary: subSummary.trim() || subTitle.trim(),
      content: subContent,
    })
    onToast(res.message, res.ok ? 'success' : 'error')
    if (res.ok) {
      setSubmitModalOpen(false)
      setSubTitle('')
      setSubSummary('')
      setSubContent('')
    }
  }

  const handleOpenDetail = async (item: PlazaItem) => {
    setDetailItem(item)
    setReviews(await ipc.fetchPlazaReviews(item.slug))
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1220px] mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-fg">
              动态广场与统一资产治理
            </h1>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              聚合 Skills / Roles / MCP / Rules，安装前强制静态安全扫描，勾选目标 Agent 一键同步（CLAUDE.md / AGENTS.md / Cursor / MCP）。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setGithubModalOpen(true)} className="btn-secondary">
              <Github size={14} />
              <span>从 GitHub 导入</span>
            </button>
            <button onClick={() => setSubmitModalOpen(true)} className="btn-primary">
              <Plus size={14} />
              <span>社区投稿</span>
            </button>
          </div>
        </div>

        {/* Top Switcher + Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 p-1 rounded-[9px]" style={{ background: 'var(--bg-2)' }}>
              <button
                onClick={() => setSubTab('plaza')}
                className="px-3.5 h-7 rounded-[6px] text-[12.5px] font-medium cursor-pointer"
                style={{
                  background: subTab === 'plaza' ? 'var(--select-bg)' : 'transparent',
                  color: subTab === 'plaza' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                广场发现 ({plazaItems.length})
              </button>
              <button
                onClick={() => setSubTab('mcp')}
                className="px-3.5 h-7 rounded-[6px] text-[12.5px] font-medium cursor-pointer"
                style={{
                  background: subTab === 'mcp' ? 'var(--select-bg)' : 'transparent',
                  color: subTab === 'mcp' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                MCP 管理 (JSON + TOML)
              </button>
              <button
                onClick={() => setSubTab('installed')}
                className="px-3.5 h-7 rounded-[6px] text-[12.5px] font-medium cursor-pointer"
                style={{
                  background: subTab === 'installed' ? 'var(--select-bg)' : 'transparent',
                  color: subTab === 'installed' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                本地已装与同步 ({installed.length})
              </button>
            </div>
            <span
              className="badge-pill"
              style={{
                background: plazaLive ? 'var(--success-soft)' : 'var(--neutral-soft)',
                color: plazaLive ? 'var(--success-text)' : 'var(--text-tertiary)',
              }}
            >
              {plazaLive ? '线上实时广场' : '本地精选缓存'}
            </span>
          </div>

          {subTab === 'plaza' && (
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['all', '全部'],
                  ['skill', 'Skills'],
                  ['role', '角色卡'],
                  ['mcp', 'MCP'],
                  ['rule', 'Rules'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setKindFilter(k)}
                  className="px-2.5 h-8 rounded-[7px] text-[12px] cursor-pointer"
                  style={{
                    background: kindFilter === k ? 'var(--select-bg)' : 'var(--bg-2)',
                    color: kindFilter === k ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${kindFilter === k ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                  }}
                >
                  {lbl}
                </button>
              ))}
              <div className="relative">
                <Search size={13} className="absolute left-3 top-2.5 text-fg-tertiary" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索技能、角色或 MCP..."
                  className="input-field !h-8 !pl-8 !w-[220px]"
                />
              </div>
            </div>
          )}
        </div>

        {/* Plaza Discovery Grid */}
        {subTab === 'mcp' ? (
          <McpManagerPanel agents={agents} onToast={onToast} />
        ) : subTab === 'plaza' ? (
          plazaLoading && plazaItems.length === 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="surface-card p-4 h-[196px] flex flex-col justify-between animate-pulse"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="h-4 w-24 rounded bg-surface-3" />
                    <div className="h-4 w-3/4 rounded bg-surface-3" />
                    <div className="h-3 w-full rounded bg-surface-3" />
                    <div className="h-3 w-2/3 rounded bg-surface-3" />
                  </div>
                  <div className="h-7 w-full rounded bg-surface-3" />
                </div>
              ))}
            </div>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {plazaItems.map((item) => {
              const isInstalled = installed.some((a) => a.slug === item.slug)
              const liked = likedSlugs.has(item.slug)
              const faved = favSlugs.has(item.slug)
              return (
                <div
                  key={item.id}
                  className={item.featured ? 'surface-card-selected p-4 flex flex-col justify-between gap-3' : 'surface-card p-4 flex flex-col justify-between gap-3'}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="badge-pill uppercase font-mono"
                          style={{ background: 'var(--bg-4)', color: 'var(--text-primary)' }}
                        >
                          {item.kind}
                        </span>
                        {item.featured && (
                          <span
                            className="badge-pill"
                            style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                          >
                            <Sparkles size={10} />
                            精选
                          </span>
                        )}
                        <span
                          className="badge-pill"
                          style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                        >
                          <ShieldCheck size={10} />
                          {item.securityScore}分
                        </span>
                      </div>
                      <span className="num font-mono text-[11.5px] text-fg-tertiary flex items-center gap-1">
                        <Star size={11} style={{ color: 'var(--warning-text)' }} />
                        {item.avgRating.toFixed(1)}
                      </span>
                    </div>

                    <h3
                      onClick={() => void handleOpenDetail(item)}
                      className="text-[14px] font-semibold text-fg hover:underline cursor-pointer mb-1"
                    >
                      {item.title}
                    </h3>
                    <div className="text-[11px] text-fg-tertiary mb-2">{item.authorName}</div>
                    <p className="text-[12.5px] text-fg-secondary leading-[19px] mb-3">
                      {item.summary}
                    </p>

                    <div className="flex flex-wrap gap-1.5">
                      {item.tags.slice(0, 4).map((tag) => (
                        <span
                          key={tag}
                          className="text-[11px] px-2 py-0.5 rounded-[5px]"
                          style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div
                    className="pt-3 flex items-center justify-between gap-2"
                    style={{ borderTop: '1px solid var(--border-subtle)' }}
                  >
                    <div className="flex items-center gap-2 text-[11.5px] text-fg-tertiary num font-mono">
                      <button
                        onClick={() => {
                          setLikedSlugs((prev) => {
                            const next = new Set(prev)
                            if (next.has(item.slug)) next.delete(item.slug)
                            else next.add(item.slug)
                            return next
                          })
                          void ipc.submitPlazaAction(`/api/v1/plaza/items/${item.slug}/like`)
                        }}
                        className="flex items-center gap-1 hover:text-fg cursor-pointer"
                        style={liked ? { color: 'var(--danger-text)' } : undefined}
                      >
                        <Heart size={12} />
                        {item.likeCount + (liked ? 1 : 0)}
                      </button>
                      <button
                        onClick={() => void handleOpenDetail(item)}
                        className="flex items-center gap-1 hover:text-fg cursor-pointer"
                      >
                        <MessageSquare size={12} />
                        {item.ratingCount}
                      </button>
                      <button
                        onClick={() => {
                          setFavSlugs((prev) => {
                            const next = new Set(prev)
                            if (next.has(item.slug)) next.delete(item.slug)
                            else next.add(item.slug)
                            return next
                          })
                          void ipc.submitPlazaAction('/api/v1/plaza/favorites', { slug: item.slug })
                          onToast(faved ? '已取消云收藏' : '已加入云收藏（跨设备同步）', 'info')
                        }}
                        className="flex items-center gap-1 hover:text-fg cursor-pointer"
                        style={faved ? { color: 'var(--warning-text)' } : undefined}
                      >
                        <Star size={12} />
                      </button>
                    </div>

                    <button
                      onClick={() => void openSecurityInstall(item)}
                      className={isInstalled ? 'btn-secondary !h-8 text-[12px]' : 'btn-primary !h-8 text-[12px]'}
                    >
                      {isInstalled ? <Check size={13} /> : <Download size={13} />}
                      <span>{isInstalled ? '重新同步' : '安全体检并安装'}</span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
          )
        ) : (
          /* Local Installed Assets Table */
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex items-center justify-between"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">
                本机资产库（非敏感清单自动同步云端 D1）
              </span>
              <button onClick={() => void loadInstalled()} className="btn-ghost !h-7 text-[12px]">
                <RefreshCw size={12} />
                <span>刷新</span>
              </button>
            </div>
            <div>
              {installed.map((asset, idx) => (
                <div
                  key={asset.slug}
                  className="p-4 flex flex-wrap items-center justify-between gap-3"
                  style={idx > 0 ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="badge-pill uppercase font-mono bg-surface-3 text-fg">
                        {asset.kind}
                      </span>
                      <span className="text-[14px] font-medium text-fg">{asset.name}</span>
                      <span
                        className="badge-pill"
                        style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                      >
                        {asset.securityVerdict}
                      </span>
                    </div>
                    <div className="text-[12px] text-fg-secondary mt-1">{asset.description}</div>
                    <div className="font-mono text-[11px] text-fg-tertiary mt-1">
                      已同步 Agent：{asset.syncedAgents.join(', ') || '仅本地留存'} · {asset.localPath}
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      await ipc.deleteInstalledAsset(asset.slug)
                      await loadInstalled()
                      onToast(`已移除本地资产 ${asset.name}`, 'info')
                    }}
                    className="btn-ghost !h-8 text-[12px]"
                    style={{ color: 'var(--danger-text)' }}
                  >
                    <Trash2 size={13} />
                    <span>移除</span>
                  </button>
                </div>
              ))}
              {installed.length === 0 && (
                <div className="py-12 text-center text-[13px] text-fg-tertiary">
                  尚未安装任何本地资产，去「广场发现」或「从 GitHub 导入」安装第一个 Skill / MCP 吧。
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Security Scan & Sync Confirmation Modal */}
      <SecurityScanModal
        open={Boolean(scanCandidate)}
        title={scanCandidate?.name || ''}
        report={scanCandidate?.report || null}
        targetAgents={targetAgents}
        availableAgents={syncableAgents}
        onToggleAgent={(id) =>
          setTargetAgents((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
        }
        onCancel={() => setScanCandidate(null)}
        onConfirm={handleConfirmInstall}
      />

      {/* Detail & Reviews Modal */}
      {detailItem && (
        <div className="modal-backdrop" onClick={() => setDetailItem(null)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-[15px] font-semibold text-fg">{detailItem.title}</h3>
                <p className="text-[12px] text-fg-tertiary">{detailItem.authorName}</p>
              </div>
              <button onClick={() => setDetailItem(null)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <pre
              className="p-3 rounded-[8px] font-mono text-[12px] whitespace-pre-wrap max-h-48 overflow-y-auto mb-4"
              style={{ background: 'var(--code-bg)', color: 'var(--code-text)' }}
            >
              {detailItem.descriptionMd}
            </pre>

            <div className="mb-3">
              <div className="text-[12.5px] font-semibold text-fg mb-2">社区评分与评论</div>
              <div className="flex flex-col gap-2 max-h-40 overflow-y-auto mb-3">
                {reviews.map((rev) => (
                  <div key={rev.id} className="p-2.5 rounded-[8px] bg-surface-2 text-[12px]">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-medium text-fg">{rev.username}</span>
                      <span className="font-mono num text-warning-text">{'★'.repeat(rev.rating)}</span>
                    </div>
                    <p className="text-fg-secondary m-0">{rev.comment}</p>
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <select
                  value={reviewRating}
                  onChange={(e) => setReviewRating(Number(e.target.value))}
                  className="input-field !w-24"
                >
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n} 星
                    </option>
                  ))}
                </select>
                <input
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  placeholder="写下你的实测评价..."
                  className="input-field flex-1"
                />
                <button
                  onClick={async () => {
                    if (!reviewText.trim()) return
                    const res = await ipc.submitPlazaAction(
                      `/api/v1/plaza/items/${detailItem.slug}/reviews`,
                      { rating: reviewRating, comment: reviewText.trim() },
                    )
                    setReviews((prev) => [
                      {
                        id: `local-${Date.now()}`,
                        itemSlug: detailItem.slug,
                        userId: 0,
                        username: '我',
                        rating: reviewRating,
                        comment: reviewText.trim(),
                        createdAt: new Date().toISOString(),
                      },
                      ...prev,
                    ])
                    setReviewText('')
                    onToast(res.message, 'success')
                  }}
                  className="btn-primary shrink-0"
                >
                  发布
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* GitHub Import Modal */}
      {githubModalOpen && (
        <div className="modal-backdrop" onClick={() => setGithubModalOpen(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">从任意 GitHub 仓库导入 Skill</h3>
              <button onClick={() => setGithubModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <input
              value={githubUrl}
              onChange={(e) => setGithubUrl(e.target.value)}
              placeholder="输入 owner/repo 或 SKILL.md 原始链接，如 obra/superpowers"
              className="input-field mb-4"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setGithubModalOpen(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleFetchGithub} className="btn-primary">
                拉取并安全扫描
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Community Submission Modal */}
      {submitModalOpen && (
        <div className="modal-backdrop" onClick={() => setSubmitModalOpen(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">向动态广场投稿（审核后公开上架）</h3>
              <button onClick={() => setSubmitModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-3 gap-2.5">
                <input
                  value={subTitle}
                  onChange={(e) => setSubTitle(e.target.value)}
                  placeholder="标题"
                  className="input-field col-span-2"
                />
                <select
                  value={subKind}
                  onChange={(e) => setSubKind(e.target.value as 'skill' | 'role' | 'mcp' | 'rule')}
                  className="input-field"
                >
                  <option value="skill">Skill</option>
                  <option value="role">角色卡</option>
                  <option value="mcp">MCP</option>
                  <option value="rule">Rules</option>
                </select>
              </div>
              <input
                value={subSummary}
                onChange={(e) => setSubSummary(e.target.value)}
                placeholder="一句话简介"
                className="input-field"
              />
              <textarea
                value={subContent}
                onChange={(e) => setSubContent(e.target.value)}
                rows={7}
                placeholder="粘贴 SKILL.md / 角色提示词 / MCP JSON..."
                className="w-full p-3 rounded-[8px] font-mono text-[12px] outline-none"
                style={{ background: 'var(--bg-3)', border: '1px solid var(--border-default)' }}
              />
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setSubmitModalOpen(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleSubmitCommunity} className="btn-primary">
                安全预检并提交审核
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
