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
  Bookmark,
  ThumbsUp,
  MessageSquare,
  Send,
  Star,
  Upload,
  Lock,
} from 'lucide-react'
import { ipc, type AuthState } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import { SecurityScanModal } from '@/components/SecurityScanModal'
import { McpManagerPanel } from '@/components/McpManagerPanel'
import {
  DEFAULT_UNLIMITED_MODELS,
  detectUnrestrictedAsset,
  UNLIMITED_TIER_ID,
} from '@codedeck/shared/types'
import type {
  AssetKind,
  DetectedAgentStatus,
  InstalledAsset,
  PlazaItem,
  PlazaReview,
  PlazaSubcategory,
  PricingModel,
  SecurityScanReport,
} from '@codedeck/shared/types'

interface PlazaPageProps {
  auth: AuthState | null
  agents: DetectedAgentStatus[]
  onOpenLogin: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const DEFAULT_SUBCATS: Record<AssetKind, PlazaSubcategory[]> = {
  skill: [
    { id: 'all', label: '全部热门' },
    { id: 'official', label: '官方精选' },
    { id: 'github', label: 'GitHub 技能库' },
    { id: 'frontend', label: '前端与设计' },
    { id: 'backend', label: '后端与架构' },
    { id: 'testing', label: '测试与排错' },
    { id: 'ai', label: 'AI 与智能体' },
    { id: 'devops', label: '运维与安全' },
    { id: 'docs', label: '文档与效率' },
  ],
  role: [
    { id: 'all', label: '全部角色' },
    { id: 'zh-roles', label: '中文角色卡' },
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
    { id: 'github', label: 'Awesome MCP 库' },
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
    { id: 'system-prompts', label: 'AI 工具系统提示' },
  ],
}

const SUBCAT_EN_LABELS: Record<string, string> = {
  all: 'All',
  official: 'Official',
  github: 'GitHub Repos',
  frontend: 'Frontend & UI',
  backend: 'Backend',
  testing: 'Testing & Debug',
  ai: 'AI & Agents',
  devops: 'DevOps & Security',
  docs: 'Docs & Productivity',
  'zh-roles': 'Chinese Roles',
  engineering: 'Engineering',
  design: 'Design & UX',
  security: 'Security',
  product: 'Product & Growth',
  'ai-data': 'AI & Data',
  devtools: 'DevTools',
  database: 'Database',
  browser: 'Browser & Search',
  cloud: 'Cloud',
  productivity: 'Productivity',
  fullstack: 'Full-Stack',
  mobile: 'Mobile',
  'system-prompts': 'System Prompts',
}

function formatCount(n: number, en = false): string {
  if (!en && n >= 10000) return `${(n / 10000).toFixed(1)}万`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(n)
}

export const PlazaPage: React.FC<PlazaPageProps> = ({ auth, agents, onOpenLogin, onToast }) => {
  const { locale, pick } = useI18n()
  const [viewMode, setViewMode] = useState<'discover' | 'mcp-manage' | 'installed'>(() => {
    const p = new URLSearchParams(window.location.search).get('subtab')
    if (p === 'mcp') return 'mcp-manage'
    if (p === 'installed') return 'installed'
    return 'discover'
  })

  // 2-Level Category Navigation: Level 1 (Kind) + Level 2 (Subcategory)
  const [kind, setKind] = useState<AssetKind>('skill')
  const [subcat, setSubcat] = useState('all')
  const [onlyFavorites, setOnlyFavorites] = useState(false)
  const [sortBy, setSortBy] = useState<'featured' | 'latest' | 'rating'>('featured')
  const [queryInput, setQueryInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pricingModels, setPricingModels] = useState<PricingModel[]>([])

  const [items, setItems] = useState<PlazaItem[]>([])
  const [subcategories, setSubcategories] = useState<PlazaSubcategory[]>(DEFAULT_SUBCATS.skill)
  const [_ecosystemTotal, setEcosystemTotal] = useState(100000)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [plazaLive, setPlazaLive] = useState(false)

  const [installed, setInstalled] = useState<InstalledAsset[]>([])
  const [favoriteSlugs, setFavoriteSlugs] = useState<string[]>([])
  const [likedSlugs, setLikedSlugs] = useState<Set<string>>(new Set())
  const [resolvingSlug, setResolvingSlug] = useState<string | null>(null)

  // Detail & Reviews Drawer
  const [detailItem, setDetailItem] = useState<PlazaItem | null>(null)
  const [reviews, setReviews] = useState<PlazaReview[]>([])
  const [loadingReviews, setLoadingReviews] = useState(false)
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewText, setReviewText] = useState('')
  const [postingReview, setPostingReview] = useState(false)

  // Community Submission Modal
  const [submitModalOpen, setSubmitModalOpen] = useState(false)
  const [subTitle, setSubTitle] = useState('')
  const [subKind, setSubKind] = useState<AssetKind>('skill')
  const [subSourceUrl, setSubSourceUrl] = useState('')
  const [subSummary, setSubSummary] = useState('')
  const [subContent, setSubContent] = useState('')
  const [subTags, setSubTags] = useState('')
  const [fetchingSubGh, setFetchingSubGh] = useState(false)
  const [submittingAsset, setSubmittingAsset] = useState(false)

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
    restrictedUnlimited?: boolean
    restrictionReason?: string
  } | null>(null)
  const [targetAgents, setTargetAgents] = useState<string[]>(['claude-code', 'codex', 'antigravity'])

  // GitHub URL quick import
  const [githubModalOpen, setGithubModalOpen] = useState(false)
  const [githubUrl, setGithubUrl] = useState('')

  const syncableAgents = agents
    .filter((a) => a.adapter.assets.skillsDir || a.adapter.assets.mcpConfigPath || a.adapter.assets.rulesFile)
    .map((a) => ({ id: a.adapter.id, name: a.adapter.name }))

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(queryInput.trim())
      setPage(1)
    }, 320)
    return () => clearTimeout(t)
  }, [queryInput])

  // P2-1: When `onlyFavorites` is enabled, fetch ALL favorited items across all pages via `slugs`!
  useEffect(() => {
    if (viewMode !== 'discover') return
    let cancelled = false
    const run = async () => {
      setLoading(true)
      try {
        if (onlyFavorites) {
          if (favoriteSlugs.length === 0) {
            if (!cancelled) {
              setItems([])
              setHasMore(false)
              setPage(1)
            }
            return
          }
          const res = await ipc.fetchPlazaItems({
            kind,
            slugs: favoriteSlugs,
            q: debouncedQuery,
            sort: sortBy,
            page: 1,
            limit: 100,
          })
          if (cancelled) return
          setItems(res.items)
          setPlazaLive(res.live)
          setHasMore(res.hasMore)
          setPage(1)
          return
        }

        const res = await ipc.fetchPlazaItems({
          kind,
          subcat,
          q: debouncedQuery,
          sort: sortBy,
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
  }, [viewMode, kind, subcat, debouncedQuery, sortBy, onlyFavorites, favoriteSlugs.join(',')])

  const loadInstalled = async () => {
    setInstalled(await ipc.listInstalledAssets())
  }

  useEffect(() => {
    void loadInstalled()
    void ipc.fetchPlazaFavorites().then(setFavoriteSlugs)
  }, [auth?.loggedIn])

  useEffect(() => {
    void ipc.get66codePricing().then(setPricingModels).catch(() => {})
  }, [])

  const handleLoadMore = async () => {
    const nextPage = page + 1
    setLoadingMore(true)
    try {
      const res = await ipc.fetchPlazaItems({
        kind,
        subcat,
        q: debouncedQuery,
        sort: sortBy,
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
    setOnlyFavorites(false)
    setKind(nextKind)
    setSubcat('all')
    setSubcategories(DEFAULT_SUBCATS[nextKind])
    setPage(1)
  }

  const handleToggleFavorite = async (item: PlazaItem, e?: React.MouseEvent) => {
    e?.stopPropagation()
    const res = await ipc.togglePlazaFavorite(item.slug)
    if (!res.ok) {
      onToast(res.message, 'error')
      return
    }
    setFavoriteSlugs((prev) =>
      res.favorited ? Array.from(new Set([item.slug, ...prev])) : prev.filter((s) => s !== item.slug),
    )
    onToast(res.message, 'success')
  }

  const handleToggleLike = async (item: PlazaItem, e?: React.MouseEvent) => {
    e?.stopPropagation()
    if (!auth?.loggedIn) {
      onToast('请先登录 66code 账号后再点赞', 'info')
      return
    }
    const res = await ipc.togglePlazaLike(item.slug)
    if (!res.ok) {
      onToast(res.message, 'error')
      return
    }
    setLikedSlugs((prev) => {
      const next = new Set(prev)
      if (res.liked) next.add(item.slug)
      else next.delete(item.slug)
      return next
    })
    setItems((prev) =>
      prev.map((it) =>
        it.slug === item.slug
          ? { ...it, likeCount: Math.max(0, it.likeCount + (res.liked ? 1 : -1)) }
          : it,
      ),
    )
    onToast(res.message, 'success')
  }

  const openItemDetail = async (item: PlazaItem) => {
    setDetailItem(item)
    setReviewText('')
    setReviewRating(5)
    setLoadingReviews(true)
    try {
      setReviews(await ipc.fetchPlazaReviews(item.slug))
    } finally {
      setLoadingReviews(false)
    }
  }

  const handlePostReview = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detailItem || !reviewText.trim()) return
    if (!auth?.loggedIn) {
      onToast('请先登录 66code 账号后再发布评论', 'info')
      return
    }
    setPostingReview(true)
    try {
      const res = await ipc.postPlazaReview(detailItem.slug, reviewRating, reviewText.trim())
      if (!res.ok) {
        onToast(res.message, 'error')
        return
      }
      setReviewText('')
      setReviews(await ipc.fetchPlazaReviews(detailItem.slug))
      onToast('评论已发布', 'success')
    } finally {
      setPostingReview(false)
    }
  }

  const handleAutoFetchSubmissionGithub = async () => {
    if (!subSourceUrl.trim()) {
      onToast('请先填入 GitHub 仓库或文件链接', 'error')
      return
    }
    setFetchingSubGh(true)
    try {
      const res = await ipc.fetchGithubAsset(subSourceUrl.trim())
      setSubContent(res.content)
      if (!subTitle.trim()) {
        const guess = subSourceUrl.trim().split('/').filter(Boolean).slice(-1)[0] || 'GitHub Asset'
        setSubTitle(guess.replace(/\.(md|json)$/i, ''))
      }
      onToast('已拉取 GitHub 内容，可补充简介后投稿', 'success')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setFetchingSubGh(false)
    }
  }

  const handleSubmitToPlaza = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!auth?.loggedIn) {
      onToast('请先登录 66code 账号后投稿', 'info')
      return
    }
    if (!subTitle.trim() || !subContent.trim()) {
      onToast('请填写名称与内容（SKILL.md / 角色提示词 / MCP JSON）', 'error')
      return
    }
    setSubmittingAsset(true)
    try {
      const tags = subTags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await ipc.submitPlazaSubmission({
        title: subTitle.trim(),
        kind: subKind,
        summary: subSummary.trim() || subTitle.trim(),
        content: subContent.trim(),
        sourceUrl: subSourceUrl.trim() || undefined,
        tags: tags.length > 0 ? tags : ['社区投稿'],
      })
      if (!res.ok) {
        onToast(res.message, 'error')
        return
      }
      setSubmitModalOpen(false)
      setSubTitle('')
      setSubSourceUrl('')
      setSubSummary('')
      setSubContent('')
      setSubTags('')
      onToast(res.message || '投稿已通过安全预检并进入审核队列', 'success')
    } finally {
      setSubmittingAsset(false)
    }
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
      const contentCheck = detectUnrestrictedAsset({
        title: item.title,
        slug: item.slug,
        summary: item.summary,
        tags: item.tags,
        content,
      })
      const restrictedUnlimited =
        item.modelRestriction === UNLIMITED_TIER_ID || contentCheck.restricted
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
        restrictedUnlimited,
        restrictionReason: item.restrictionReason || contentCheck.reasons[0],
      })
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setResolvingSlug(null)
    }
  }

  const handleConfirmInstall = async (allowOverride: boolean, selectedUnlimitedModel?: string) => {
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
        restrictedTier: scanCandidate.restrictedUnlimited ? UNLIMITED_TIER_ID : null,
        boundModel: scanCandidate.restrictedUnlimited ? selectedUnlimitedModel || DEFAULT_UNLIMITED_MODELS[0] : null,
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
      const ghCheck = detectUnrestrictedAsset({
        title: slug,
        slug,
        summary: res.resolvedUrl,
        content: res.content,
      })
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
        restrictedUnlimited: ghCheck.restricted,
        restrictionReason: ghCheck.reasons[0],
      })
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const level1Tabs: Array<{ id: AssetKind; label: string }> = [
    { id: 'skill', label: pick('Skills 技能', 'Skills') },
    { id: 'role', label: pick('角色卡 Roles', 'Roles') },
    { id: 'mcp', label: pick('MCP 服务', 'MCP Servers') },
    { id: 'rule', label: pick('规范 Rules', 'Rules') },
  ]

  const displayedItems = onlyFavorites
    ? items.filter((it) => favoriteSlugs.includes(it.slug))
    : items

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1200px] mx-auto flex flex-col gap-4">
        {/* Clean Header (removed "25+ 开源仓库聚合 · 10.1万+") */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-[20px] font-semibold tracking-tight text-fg">
                {pick('技能广场与 MCP', 'Skills Plaza & MCP')}
              </h1>
              {!plazaLive && (
                <span
                  className="badge-pill"
                  style={{
                    background: 'var(--neutral-soft)',
                    color: 'var(--text-tertiary)',
                  }}
                >
                  {pick('离线缓存', 'Offline Cache')}
                </span>
              )}
            </div>
            <p className="text-[13px] text-fg-secondary mt-0.5">
              {pick(
                '一键安装技能、角色卡、MCP 服务与工程规范，支持收藏、评论与投稿。',
                'Discover and install Skills, Roles, MCP servers, and Rules with favorites, reviews, and submissions.',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button onClick={() => setSubmitModalOpen(true)} className="btn-primary !h-8 text-[12.5px]">
              <Upload size={13} />
              <span>{pick('投稿', 'Submit')}</span>
            </button>
            <button onClick={() => setGithubModalOpen(true)} className="btn-secondary !h-8 text-[12.5px]">
              <Github size={13} />
              <span>{pick('GitHub 导入', 'Import GitHub')}</span>
            </button>
            <button
              onClick={() => setViewMode(viewMode === 'mcp-manage' ? 'discover' : 'mcp-manage')}
              className={viewMode === 'mcp-manage' ? 'btn-primary !h-8 text-[12.5px]' : 'btn-secondary !h-8 text-[12.5px]'}
            >
              <span>{pick('MCP 管理', 'Manage MCP')}</span>
            </button>
            <button
              onClick={() => setViewMode(viewMode === 'installed' ? 'discover' : 'installed')}
              className={viewMode === 'installed' ? 'btn-primary !h-8 text-[12.5px]' : 'btn-ghost !h-8 text-[12.5px]'}
            >
              <span>{pick(`已安装 (${installed.length})`, `Installed (${installed.length})`)}</span>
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
                </button>
              )
            })}
          </div>

          {viewMode === 'discover' && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as 'featured' | 'latest' | 'rating')
                  setPage(1)
                }}
                className="input-field !h-8 !w-auto text-[12px]"
                title={pick('排序方式（较老内容自动沉底）', 'Sort order')}
              >
                <option value="featured">{pick('推荐（新优先）', 'Featured')}</option>
                <option value="latest">{pick('最新发布', 'Latest')}</option>
                <option value="rating">{pick('高分优先', 'Top Rated')}</option>
              </select>
              <button
                onClick={() => setOnlyFavorites((v) => !v)}
                className="px-3 h-8 rounded-[8px] text-[12px] font-medium cursor-pointer flex items-center gap-1.5 transition-colors"
                style={{
                  background: onlyFavorites ? 'var(--select-bg)' : 'var(--bg-2)',
                  color: onlyFavorites ? 'var(--accent-text)' : 'var(--text-secondary)',
                  border: `1px solid ${onlyFavorites ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                }}
              >
                <Bookmark size={12} fill={onlyFavorites ? 'currentColor' : 'none'} />
                <span>{pick(`我的收藏 (${favoriteSlugs.length})`, `Saved (${favoriteSlugs.length})`)}</span>
              </button>
              <div className="relative w-[240px]">
                <Search size={13} className="absolute left-3 top-2.5 text-fg-tertiary" />
                <input
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder={pick('搜索技能、角色、MCP...', 'Search skills, roles, MCP...')}
                  className="input-field !h-8 !pl-8 text-[12.5px]"
                />
              </div>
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
                    setOnlyFavorites(false)
                    setPage(1)
                  }}
                  className="px-3 h-7 rounded-full text-[12px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--brand)' : 'var(--bg-2)',
                    color: active ? 'var(--text-on-accent)' : 'var(--text-secondary)',
                    border: `1px solid ${active ? 'transparent' : 'var(--border-subtle)'}`,
                  }}
                >
                  {locale === 'en' ? SUBCAT_EN_LABELS[sc.id] || sc.label : sc.label}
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
                      {asset.restrictedTier === UNLIMITED_TIER_ID && (
                        <span
                          className="badge-pill shrink-0 flex items-center gap-1 font-mono"
                          style={{ background: 'var(--warning-soft)', color: 'var(--warning-text)' }}
                        >
                          <Lock size={10} />
                          仅限无限组{asset.boundModel ? ` · ${asset.boundModel}` : ''}
                        </span>
                      )}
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
              <div key={idx} className="surface-card p-4 h-[180px] flex flex-col justify-between animate-pulse">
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
              {displayedItems.map((item) => {
                const isInstalled = installed.some((a) => a.slug === item.slug)
                const isFav = favoriteSlugs.includes(item.slug)
                const isLiked = likedSlugs.has(item.slug)
                const isResolving = resolvingSlug === item.slug
                return (
                  <div
                    key={item.id}
                    onClick={() => void openItemDetail(item)}
                    className="surface-card card-lift p-4 flex flex-col justify-between gap-3 cursor-pointer"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="badge-pill font-mono truncate max-w-[140px]"
                            style={{ background: 'var(--bg-4)', color: 'var(--text-secondary)' }}
                          >
                            {item.sourceBadge || item.sourceType}
                          </span>
                          {item.modelRestriction === UNLIMITED_TIER_ID && (
                            <span
                              className="badge-pill shrink-0 flex items-center gap-1"
                              style={{ background: 'var(--warning-soft)', color: 'var(--warning-text)' }}
                              title="破除限制内容，仅限使用 66code 无限组模型"
                            >
                              <Lock size={10} />
                              {pick('仅限无限组', 'Unlimited Only')}
                            </span>
                          )}
                          {item.freshness === 'stale' && (
                            <span
                              className="badge-pill shrink-0"
                              style={{ background: 'var(--neutral-soft)', color: 'var(--text-tertiary)' }}
                            >
                              {pick('较早', 'Older')}
                            </span>
                          )}
                        </div>
                        <span className="font-mono num text-[11.5px] text-fg-tertiary shrink-0">
                          {item.installCount > 0
                            ? `${formatCount(item.installCount, locale === 'en')} ${pick('安装', 'installs')}`
                            : pick('官方收录', 'Curated')}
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
                      <div className="flex items-center gap-0.5">
                        <button
                          onClick={(e) => void handleToggleFavorite(item, e)}
                          className="btn-ghost !h-7 !px-1.5 text-[11.5px]"
                          style={{ color: isFav ? 'var(--brand)' : undefined }}
                          title={isFav ? '取消收藏' : '收藏'}
                        >
                          <Bookmark size={12} fill={isFav ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          onClick={(e) => void handleToggleLike(item, e)}
                          className="btn-ghost !h-7 !px-1.5 text-[11.5px] font-mono num"
                          style={{ color: isLiked ? 'var(--brand)' : undefined }}
                          title="点赞"
                        >
                          <ThumbsUp size={12} />
                          <span>{formatCount(item.likeCount || 0)}</span>
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            void openItemDetail(item)
                          }}
                          className="btn-ghost !h-7 !px-1.5 text-[11.5px]"
                          title="查看详情与评论"
                        >
                          <MessageSquare size={12} />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            void ipc.openExternal(item.sourceUrl)
                          }}
                          className="btn-ghost !h-7 !px-1.5 text-[11.5px]"
                          title="打开源仓库"
                        >
                          <ExternalLink size={12} />
                        </button>
                      </div>

                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          void openSecurityInstall(item)
                        }}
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

            {displayedItems.length === 0 && !loading && (
              <div className="surface-card py-12 text-center text-[13px] text-fg-tertiary">
                {onlyFavorites
                  ? '当前分类下还没有收藏项，点击卡片左下角书签即可收藏'
                  : '未找到匹配项，试试更换关键词（如 react、python、postgres、翻译）'}
              </div>
            )}

            {hasMore && !onlyFavorites && (
              <div className="flex justify-center pt-2">
                <button onClick={() => void handleLoadMore()} disabled={loadingMore} className="btn-secondary !px-6">
                  {loadingMore ? '加载中...' : '加载更多'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Item Detail & Community Reviews Modal */}
      {detailItem && (
        <div className="modal-backdrop" onClick={() => setDetailItem(null)}>
          <div
            className="modal-panel p-5 max-w-[600px] max-h-[84vh] flex flex-col gap-4 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="badge-pill font-mono" style={{ background: 'var(--bg-4)' }}>
                    {detailItem.sourceBadge || detailItem.kind}
                  </span>
                  <span className="text-[12px] text-fg-tertiary truncate">{detailItem.authorName}</span>
                </div>
                <h3 className="text-[17px] font-semibold text-fg mt-1.5">{detailItem.title}</h3>
              </div>
              <button onClick={() => setDetailItem(null)} className="btn-ghost !h-7 !w-7 !p-0 shrink-0">
                <X size={15} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col gap-4 pr-1">
              <p className="text-[13px] text-fg-secondary leading-relaxed">{detailItem.summary}</p>

              {detailItem.modelRestriction === UNLIMITED_TIER_ID && (
                <div
                  className="p-3 rounded-[10px] text-[12px] flex flex-col gap-1.5"
                  style={{
                    background: 'var(--warning-soft)',
                    border: '1px solid var(--warning-border)',
                    color: 'var(--warning-text)',
                  }}
                >
                  <div className="font-semibold flex items-center gap-1.5">
                    <Lock size={13} />
                    <span>模型限制：仅限使用 66code 无限组模型</span>
                  </div>
                  <div className="text-fg-secondary">
                    允许的模型：
                    <span className="font-mono ml-1 text-fg">
                      {(detailItem.allowedModels || DEFAULT_UNLIMITED_MODELS).join(' / ')}
                    </span>
                    （其他模型不可选）
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void openSecurityInstall(detailItem)}
                  className="btn-primary !h-8 text-[12.5px]"
                >
                  <Download size={13} />
                  <span>安全体检并安装</span>
                </button>
                <button
                  onClick={() => void handleToggleFavorite(detailItem)}
                  className="btn-secondary !h-8 text-[12.5px]"
                >
                  <Bookmark
                    size={13}
                    fill={favoriteSlugs.includes(detailItem.slug) ? 'currentColor' : 'none'}
                  />
                  <span>{favoriteSlugs.includes(detailItem.slug) ? '已收藏' : '收藏'}</span>
                </button>
                <button
                  onClick={() => void handleToggleLike(detailItem)}
                  className="btn-secondary !h-8 text-[12.5px]"
                >
                  <ThumbsUp size={13} />
                  <span className="font-mono num">{formatCount(detailItem.likeCount || 0)}</span>
                </button>
                <button
                  onClick={() => void ipc.openExternal(detailItem.sourceUrl)}
                  className="btn-ghost !h-8 text-[12.5px]"
                >
                  <ExternalLink size={13} />
                  <span>查看源仓库</span>
                </button>
              </div>

              {/* Community Reviews */}
              <div className="pt-3 flex flex-col gap-3" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                <div className="flex items-center justify-between">
                  <span className="text-[13.5px] font-semibold text-fg">
                    社区评价 ({reviews.length})
                  </span>
                  {!auth?.loggedIn && (
                    <button
                      onClick={() => {
                        setDetailItem(null)
                        onOpenLogin()
                      }}
                      className="text-[12px] cursor-pointer hover:underline"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      登录 66code 参与评论 →
                    </button>
                  )}
                </div>

                <form onSubmit={handlePostReview} className="flex flex-col gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] text-fg-secondary">
                    <span>评分：</span>
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setReviewRating(star)}
                        className="cursor-pointer p-0.5"
                        style={{ color: star <= reviewRating ? 'var(--warning)' : 'var(--text-tertiary)' }}
                      >
                        <Star size={14} fill={star <= reviewRating ? 'currentColor' : 'none'} />
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={reviewText}
                      onChange={(e) => setReviewText(e.target.value)}
                      placeholder={auth?.loggedIn ? '分享你的实测体验或使用技巧...' : '登录后即可发布评论'}
                      className="input-field !h-8 text-[12.5px] flex-1"
                    />
                    <button
                      type="submit"
                      disabled={postingReview || !reviewText.trim()}
                      className="btn-primary !h-8 !px-3 text-[12px]"
                    >
                      <Send size={12} />
                      <span>{postingReview ? '发送中' : '发表'}</span>
                    </button>
                  </div>
                </form>

                {loadingReviews ? (
                  <div className="py-4 text-center text-[12px] text-fg-tertiary">加载评论中...</div>
                ) : reviews.length === 0 ? (
                  <div className="py-4 text-center text-[12px] text-fg-tertiary">暂无评价，来抢个沙发</div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {reviews.map((rev) => (
                      <div
                        key={rev.id}
                        className="p-3 rounded-[10px] flex flex-col gap-1"
                        style={{ background: 'var(--bg-3)' }}
                      >
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span className="font-medium text-fg">{rev.username}</span>
                          <span className="font-mono num" style={{ color: 'var(--warning)' }}>
                            {'★'.repeat(Math.max(1, Math.min(5, rev.rating)))}
                          </span>
                        </div>
                        <p className="text-[12.5px] text-fg-secondary">{rev.comment}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Community Submission Modal */}
      {submitModalOpen && (
        <div className="modal-backdrop" onClick={() => setSubmitModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[540px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg flex items-center gap-2">
                <Upload size={15} style={{ color: 'var(--brand)' }} />
                投稿技能 / 角色卡 / MCP 到广场
              </h3>
              <button onClick={() => setSubmitModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>

            {!auth?.loggedIn ? (
              <div className="py-6 text-center flex flex-col items-center gap-3">
                <p className="text-[13px] text-fg-secondary">投稿前请先登录 66code 账号，系统将自动进行静态安全扫描。</p>
                <button
                  onClick={() => {
                    setSubmitModalOpen(false)
                    onOpenLogin()
                  }}
                  className="btn-primary"
                >
                  前往登录 66code
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitToPlaza} className="flex flex-col gap-3">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2">
                    <label className="text-[12px] text-fg-secondary block mb-1">资产名称</label>
                    <input
                      value={subTitle}
                      onChange={(e) => setSubTitle(e.target.value)}
                      placeholder="例如：Rust 性能诊断专家"
                      className="input-field !h-9 text-[12.5px]"
                    />
                  </div>
                  <div>
                    <label className="text-[12px] text-fg-secondary block mb-1">类型</label>
                    <select
                      value={subKind}
                      onChange={(e) => setSubKind(e.target.value as AssetKind)}
                      className="input-field !h-9 text-[12.5px]"
                    >
                      <option value="skill">Skill 技能</option>
                      <option value="role">角色卡 Role</option>
                      <option value="mcp">MCP 服务</option>
                      <option value="rule">规范 Rule</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">GitHub 来源链接（可选，支持一键拉取）</label>
                  <div className="flex gap-2">
                    <input
                      value={subSourceUrl}
                      onChange={(e) => setSubSourceUrl(e.target.value)}
                      placeholder="https://github.com/owner/repo"
                      className="input-field !h-9 font-mono text-[12px] flex-1"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAutoFetchSubmissionGithub()}
                      disabled={fetchingSubGh}
                      className="btn-secondary !h-9 text-[12px] shrink-0"
                    >
                      {fetchingSubGh ? '拉取中...' : '自动填充'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">一句话简介</label>
                  <input
                    value={subSummary}
                    onChange={(e) => setSubSummary(e.target.value)}
                    placeholder="说明适用场景与核心价值"
                    className="input-field !h-9 text-[12.5px]"
                  />
                </div>

                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">内容正文（SKILL.md / 角色提示词 / MCP JSON）</label>
                  <textarea
                    value={subContent}
                    onChange={(e) => setSubContent(e.target.value)}
                    rows={5}
                    placeholder="粘贴技能正文或 MCP JSON 配置，提交时会自动执行安全预检..."
                    className="input-field !h-auto py-2 font-mono text-[12px]"
                  />
                </div>

                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1">标签（逗号分隔，可选）</label>
                  <input
                    value={subTags}
                    onChange={(e) => setSubTags(e.target.value)}
                    placeholder="前端, React, 效率"
                    className="input-field !h-8 text-[12px]"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11.5px] text-fg-tertiary flex items-center gap-1">
                    <ShieldCheck size={12} style={{ color: 'var(--success-text)' }} />
                    提交自动安全预检后进入审核
                  </span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setSubmitModalOpen(false)} className="btn-secondary">
                      取消
                    </button>
                    <button type="submit" disabled={submittingAsset} className="btn-primary">
                      {submittingAsset ? '提交中...' : '确认投稿'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Mandatory Local Security Scan Gate Modal */}
      {scanCandidate && (
        <SecurityScanModal
          open={true}
          title={scanCandidate.name}
          report={scanCandidate.report}
          targetAgents={targetAgents}
          availableAgents={syncableAgents}
          restrictedUnlimited={Boolean(scanCandidate.restrictedUnlimited)}
          restrictionReason={scanCandidate.restrictionReason}
          has66codeLogin={Boolean(auth?.loggedIn)}
          pricingModels={pricingModels}
          onRequestLogin={() => {
            setScanCandidate(null)
            onOpenLogin()
          }}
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
