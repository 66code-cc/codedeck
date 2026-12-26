import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { scanAssetFiles } from '@codedeck/shared/security-scanner'
import {
  enrichPlazaItemPolicy,
  fetchOnlineMcps,
  fetchOnlineRoles,
  fetchOnlineRules,
  fetchOnlineSkills,
  resolveRemoteAssetContent,
  SUBCATEGORIES_BY_KIND,
  type AggregatedPlazaItem,
} from './aggregator.js'

export interface Env {
  DB: D1Database
  BUNDLES: R2Bucket
  AUTH_API_BASE: string
  CORS_ORIGIN?: string
  FEEDBACK_WEBHOOK_URL?: string
}

interface VerifiedUser {
  id: number
  username: string
  email: string
  role: string
}

interface PlazaRow {
  id: string
  slug: string
  kind: string
  title: string
  summary: string
  description_md: string
  author_name: string
  source_type: string
  source_url: string
  r2_bundle_key: string | null
  sha256: string | null
  security_verdict: string
  security_score: number
  status: string
  install_count: number
  like_count: number
  avg_rating: number
  rating_count: number
  tags_json: string
  compat_agents_json: string
  install_spec_json: string
  featured: number
  created_at: string
  updated_at: string
}

const app = new Hono<{ Bindings: Env }>()

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  }),
)

function mapRow(row: PlazaRow) {
  return {
    id: row.id,
    slug: row.slug,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    descriptionMd: row.description_md,
    authorName: row.author_name,
    sourceType: row.source_type,
    sourceUrl: row.source_url,
    r2BundleKey: row.r2_bundle_key,
    sha256: row.sha256,
    securityVerdict: row.security_verdict,
    securityScore: row.security_score,
    installCount: row.install_count,
    likeCount: row.like_count,
    avgRating: row.avg_rating,
    ratingCount: row.rating_count,
    tags: safeParseJson<string[]>(row.tags_json, []),
    compatAgents: safeParseJson<string[]>(row.compat_agents_json, []),
    installSpec: safeParseJson<Record<string, unknown>>(row.install_spec_json, {}),
    featured: row.featured === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Verifies a 66code Bearer JWT via upstream /api/v1/auth/me without sharing JWT_SECRET or DB access.
 */
export async function verify66codeUser(
  authHeader: string | undefined,
  env: Env,
  fetcher: typeof fetch = fetch,
): Promise<VerifiedUser | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null
  const token = authHeader.slice(7).trim()
  if (!token) return null

  const base = (env.AUTH_API_BASE || 'https://api.66code.cc').replace(/\/$/, '')
  const resp = await fetcher(`${base}/api/v1/auth/me`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'CodeDeck-Plaza-Worker/0.1.1',
      Accept: 'application/json',
    },
  })
  if (!resp.ok) return null
  const body = (await resp.json()) as {
    code?: number
    data?: Partial<VerifiedUser>
    id?: number
    username?: string
    email?: string
    role?: string
  }
  const u = body.data || body
  if (!u || typeof u.id !== 'number') return null
  return {
    id: u.id,
    username: u.username || u.email || `user_${u.id}`,
    email: u.email || '',
    role: u.role || 'user',
  }
}

app.get('/health', (c) => {
  return c.json({ ok: true, service: 'codedeck-plaza-worker', ts: new Date().toISOString() })
})

app.get('/api/v1/plaza/health', (c) => {
  return c.json({ ok: true, service: 'codedeck-plaza', ts: new Date().toISOString() })
})

app.get('/api/v1/plaza/items', async (c) => {
  const kindRaw = c.req.query('kind') || 'skill'
  const kind = ['skill', 'role', 'mcp', 'rule'].includes(kindRaw)
    ? (kindRaw as 'skill' | 'role' | 'mcp' | 'rule')
    : 'skill'
  const subcat = (c.req.query('subcat') || 'all').trim().toLowerCase()
  const q = (c.req.query('q') || '').trim()
  const slugsRaw = (c.req.query('slugs') || '').trim()
  const slugFilterSet = slugsRaw
    ? new Set(
        slugsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null
  const sort = c.req.query('sort') || 'featured'
  const page = Math.max(1, Number(c.req.query('page') || 1))
  const limit = Math.min(100, Math.max(6, Number(c.req.query('limit') || 24)))
  const includeOnline = c.req.query('online') !== '0'

  // 1. Load local curated/official/community DB rows
  const conditions: string[] = ["status = 'approved'", 'kind = ?']
  const binds: unknown[] = [kind]
  if (q) {
    conditions.push('(title LIKE ? OR summary LIKE ? OR tags_json LIKE ?)')
    const like = `%${q}%`
    binds.push(like, like, like)
  }

  const orderBy =
    sort === 'latest'
      ? 'created_at DESC'
      : sort === 'rating'
        ? 'avg_rating DESC, rating_count DESC'
        : 'featured DESC, install_count DESC, like_count DESC'

  const sql = `SELECT * FROM plaza_items WHERE ${conditions.join(' AND ')} ORDER BY ${orderBy} LIMIT 100`
  const stmt = c.env.DB.prepare(sql)
  const dbRes = await stmt.bind(...binds).all<PlazaRow>()
  const dbItems: AggregatedPlazaItem[] = (dbRes.results || []).map((r) => {
    const mapped = mapRow(r)
    return {
      ...mapped,
      kind: mapped.kind as 'skill' | 'role' | 'mcp' | 'rule',
      sourceType: mapped.sourceType as 'official' | 'seeded' | 'community',
      securityVerdict: mapped.securityVerdict as 'safe' | 'caution' | 'blocked',
      subcategory: mapped.sourceType === 'official' ? 'official' : inferLocalSubcat(kind, mapped.title, mapped.tags),
      sourceBadge: mapped.sourceType === 'official' ? '66code 官方' : '精选收录',
    }
  })

  // 2. Live online aggregation (skills.sh / Official MCP Registry / agency-agents & VoltAgent / awesome-cursorrules)
  let onlineItems: AggregatedPlazaItem[] = []
  let ecosystemTotal = dbItems.length

  if (includeOnline && subcat !== 'official') {
    if (kind === 'skill') {
      const live = await fetchOnlineSkills(q, subcat)
      onlineItems = live.items
      ecosystemTotal = live.ecosystemTotal
    } else if (kind === 'role') {
      const live = await fetchOnlineRoles()
      onlineItems = live.items
      ecosystemTotal = live.ecosystemTotal + dbItems.length
    } else if (kind === 'mcp') {
      const live = await fetchOnlineMcps(q, subcat)
      onlineItems = live.items
      ecosystemTotal = live.ecosystemTotal
    } else if (kind === 'rule') {
      const live = await fetchOnlineRules()
      onlineItems = live.items
      ecosystemTotal = live.ecosystemTotal + dbItems.length
    }
  }

  // 3. Merge deduplicated + filter by subcategory & search query
  const merged: AggregatedPlazaItem[] = []
  const seenSlugs = new Set<string>()
  const qLower = q.toLowerCase()

  const pushIfMatch = (rawItem: AggregatedPlazaItem, checkQuery: boolean) => {
    const item = enrichPlazaItemPolicy(rawItem)
    if (seenSlugs.has(item.slug)) return
    if (slugFilterSet && !slugFilterSet.has(item.slug)) return
    if (!slugFilterSet && subcat !== 'all') {
      if (subcat === 'official') {
        if (item.sourceType !== 'official' && !item.featured) return
      } else if (subcat === 'github') {
        if (!item.tags.includes('github')) return
      } else if (item.subcategory !== subcat && !(kind === 'skill' && item.sourceType === 'online' && !qLower)) {
        return
      }
    }
    if (checkQuery && qLower) {
      const hay = `${item.title} ${item.summary} ${item.authorName} ${item.tags.join(' ')}`.toLowerCase()
      if (!hay.includes(qLower)) return
    }
    seenSlugs.add(item.slug)
    merged.push(item)
  }

  // Push official items (excluding internal benchmark items on default browse) + massive online items, then rank by freshness + popularity
  for (const item of dbItems) {
    if (subcat === 'all' && item.slug.includes('downgrade-check')) continue
    pushIfMatch(item, false)
  }
  for (const item of onlineItems) {
    // Roles & Rules are full in-memory indexes so filter query locally; skills.sh & MCP already queried upstream
    pushIfMatch(item, kind === 'role' || kind === 'rule')
  }

  const freshnessRank = (item: AggregatedPlazaItem): number =>
    item.freshness === 'stale' ? 2 : item.freshness === 'aging' ? 1 : 0

  // Pin official MCP first, ALWAYS place fresh items above aging & stale/legacy items, then apply user sort!
  merged.sort((a, b) => {
    const aPin = a.slug === 'mcp-openai-image' ? 1 : 0
    const bPin = b.slug === 'mcp-openai-image' ? 1 : 0
    if (aPin !== bPin) return bPin - aPin

    const fDiff = freshnessRank(a) - freshnessRank(b)
    if (fDiff !== 0) return fDiff

    if (sort === 'latest') {
      return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0)
    }
    if (sort === 'rating') {
      return (b.avgRating || 0) - (a.avgRating || 0) || (b.ratingCount || 0) - (a.ratingCount || 0)
    }
    return (b.installCount || 0) - (a.installCount || 0)
  })

  const totalMatched = merged.length
  const start = (page - 1) * limit
  const paged = merged.slice(start, start + limit)

  return c.json({
    items: paged,
    kind,
    subcat,
    page,
    limit,
    totalCount: totalMatched,
    ecosystemTotal,
    hasMore: start + limit < totalMatched,
    subcategories: SUBCATEGORIES_BY_KIND[kind],
  })
})

app.post('/api/v1/plaza/resolve', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    resolver?: string
    rawUrl?: string
    source?: string
    skillId?: string
    repo?: string
    sourceUrl?: string
  }
  const content = await resolveRemoteAssetContent(body)
  if (!content) {
    return c.json({ error: '未能拉取到该资产的远程内容' }, 404)
  }
  return c.json({ ok: true, content })
})

function inferLocalSubcat(kind: string, title: string, tags: string[]): string {
  const t = `${title} ${tags.join(' ')}`.toLowerCase()
  if (kind === 'skill') {
    if (/react|ui|前端|设计/.test(t)) return 'frontend'
    if (/test|tdd|debug|排错|review|playwright/.test(t)) return 'testing'
    if (/rust|sql|api|重构|架构/.test(t)) return 'backend'
    return 'official'
  }
  if (kind === 'role') {
    if (/前端|ui|设计/.test(t)) return 'design'
    if (/安全|漏洞|审计|缺陷|review/.test(t)) return 'security'
    if (/sre|运维|数据库/.test(t)) return 'devops'
    return 'engineering'
  }
  if (kind === 'mcp') {
    if (/postgres|sqlite|sql/.test(t)) return 'database'
    if (/playwright|浏览器/.test(t)) return 'browser'
    if (/github|context7|文件/.test(t)) return 'devtools'
    return 'official'
  }
  if (/typescript|react|ui/.test(t)) return 'frontend'
  if (/rust/.test(t)) return 'backend'
  return 'fullstack'
}

app.get('/api/v1/plaza/items/:slug', async (c) => {
  const slug = c.req.param('slug')
  const row = await c.env.DB.prepare(
    "SELECT * FROM plaza_items WHERE slug = ? AND status = 'approved'",
  )
    .bind(slug)
    .first<PlazaRow>()
  if (!row) return c.json({ error: '资产不存在' }, 404)
  return c.json({ item: mapRow(row) })
})

app.post('/api/v1/plaza/items/:slug/install', async (c) => {
  const slug = c.req.param('slug')
  await c.env.DB.prepare('UPDATE plaza_items SET install_count = install_count + 1 WHERE slug = ?')
    .bind(slug)
    .run()
  return c.json({ ok: true })
})

app.post('/api/v1/plaza/items/:slug/like', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录 66code 账号' }, 401)
  const slug = c.req.param('slug')

  const existing = await c.env.DB.prepare(
    'SELECT 1 FROM plaza_likes WHERE user_id = ? AND item_slug = ?',
  )
    .bind(user.id, slug)
    .first()

  if (existing) {
    await c.env.DB.prepare('DELETE FROM plaza_likes WHERE user_id = ? AND item_slug = ?')
      .bind(user.id, slug)
      .run()
    await c.env.DB.prepare(
      'UPDATE plaza_items SET like_count = MAX(0, like_count - 1) WHERE slug = ?',
    )
      .bind(slug)
      .run()
    return c.json({ ok: true, liked: false, message: '已取消点赞' })
  }

  await c.env.DB.prepare(
    'INSERT INTO plaza_likes(user_id, item_slug, created_at) VALUES (?, ?, ?)',
  )
    .bind(user.id, slug, new Date().toISOString())
    .run()
  await c.env.DB.prepare('UPDATE plaza_items SET like_count = like_count + 1 WHERE slug = ?')
    .bind(slug)
    .run()
  return c.json({ ok: true, liked: true, message: '点赞成功' })
})

app.get('/api/v1/plaza/items/:slug/reviews', async (c) => {
  const slug = c.req.param('slug')
  const res = await c.env.DB.prepare(
    'SELECT id, item_slug, user_id, username, rating, comment, created_at FROM plaza_reviews WHERE item_slug = ? ORDER BY created_at DESC LIMIT 50',
  )
    .bind(slug)
    .all<{
      id: string
      item_slug: string
      user_id: number
      username: string
      rating: number
      comment: string
      created_at: string
    }>()
  return c.json({
    reviews: (res.results || []).map((r) => ({
      id: r.id,
      itemSlug: r.item_slug,
      userId: r.user_id,
      username: r.username,
      rating: r.rating,
      comment: r.comment,
      createdAt: r.created_at,
    })),
  })
})

app.post('/api/v1/plaza/items/:slug/reviews', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录 66code 账号' }, 401)
  const slug = c.req.param('slug')
  const body = (await c.req.json().catch(() => ({}))) as { rating?: number; comment?: string }
  const rating = Math.min(5, Math.max(1, Math.round(Number(body.rating || 5))))
  const comment = String(body.comment || '').trim().slice(0, 800)
  if (!comment) return c.json({ error: '评论内容不能为空' }, 400)

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  await c.env.DB.prepare(
    'INSERT INTO plaza_reviews(id, item_slug, user_id, username, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, slug, user.id, user.username, rating, comment, now)
    .run()

  await c.env.DB.prepare(
    `UPDATE plaza_items
     SET rating_count = (SELECT COUNT(*) FROM plaza_reviews WHERE item_slug = ?),
         avg_rating = COALESCE((SELECT AVG(rating) FROM plaza_reviews WHERE item_slug = ?), 5.0)
     WHERE slug = ?`,
  )
    .bind(slug, slug, slug)
    .run()

  return c.json({ ok: true, id, message: '评价已发布' }, 201)
})

app.get('/api/v1/plaza/favorites', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录 66code 账号' }, 401)
  const res = await c.env.DB.prepare(
    'SELECT item_slug FROM plaza_favorites WHERE user_id = ? ORDER BY created_at DESC',
  )
    .bind(user.id)
    .all<{ item_slug: string }>()
  return c.json({ slugs: (res.results || []).map((r) => r.item_slug) })
})

app.post('/api/v1/plaza/favorites', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录 66code 账号' }, 401)
  const body = (await c.req.json().catch(() => ({}))) as { slug?: string }
  const slug = String(body.slug || '').trim()
  if (!slug) return c.json({ error: '缺少 slug' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT 1 FROM plaza_favorites WHERE user_id = ? AND item_slug = ?',
  )
    .bind(user.id, slug)
    .first()

  if (existing) {
    await c.env.DB.prepare('DELETE FROM plaza_favorites WHERE user_id = ? AND item_slug = ?')
      .bind(user.id, slug)
      .run()
    return c.json({ ok: true, favorited: false, message: '已取消云收藏' })
  }
  await c.env.DB.prepare(
    'INSERT INTO plaza_favorites(user_id, item_slug, created_at) VALUES (?, ?, ?)',
  )
    .bind(user.id, slug, new Date().toISOString())
    .run()
  return c.json({ ok: true, favorited: true, message: '已加入云收藏' })
})

app.post('/api/v1/plaza/submissions', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录 66code 账号后投稿' }, 401)

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string
    kind?: string
    summary?: string
    content?: string
    sourceUrl?: string
    tags?: string[]
    compatAgents?: string[]
  }

  const title = String(body.title || '').trim()
  const kind = String(body.kind || 'skill')
  const content = String(body.content || '')
  if (!title || !content || !['skill', 'role', 'mcp', 'rule'].includes(kind)) {
    return c.json({ error: '标题、类型或内容无效' }, 400)
  }

  // Mandatory static security pre-scan at ingestion
  const scan = scanAssetFiles([{ path: kind === 'mcp' ? 'mcp.json' : 'SKILL.md', content }])
  if (scan.verdict === 'blocked') {
    return c.json(
      {
        error: '投稿未通过安全预检（检测到高危命令或窃密规则），已拒绝入库',
        scanReport: scan,
      },
      422,
    )
  }

  const id = crypto.randomUUID()
  const slugBase = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32)
  const slug = `${slugBase || 'community'}-${id.slice(0, 6)}`
  const hash = await sha256Hex(content)
  const r2Key = `submissions/${kind}/${slug}.txt`
  const now = new Date().toISOString()

  await c.env.BUNDLES.put(r2Key, content, {
    httpMetadata: { contentType: 'text/plain; charset=utf-8' },
  })

  await c.env.DB.prepare(
    `INSERT INTO plaza_items (
      id, slug, kind, title, summary, description_md, author_id, author_name,
      source_type, source_url, r2_bundle_key, sha256, security_verdict, security_score,
      status, tags_json, compat_agents_json, install_spec_json, featured, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'community', ?, ?, ?, ?, ?, 'pending', ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      id,
      slug,
      kind,
      title,
      String(body.summary || title).slice(0, 240),
      content.slice(0, 8000),
      user.id,
      user.username,
      String(body.sourceUrl || ''),
      r2Key,
      hash,
      scan.verdict,
      scan.score,
      JSON.stringify(body.tags || ['社区投稿']),
      JSON.stringify(body.compatAgents || ['claude-code', 'codex', 'opencode']),
      JSON.stringify({ content }),
      now,
      now,
    )
    .run()

  return c.json({ ok: true, id, slug, status: 'pending', message: '投稿已通过安全预检，进入人工审核队列' }, 201)
})

// Admin moderation queue (gated by 66code admin role)
app.get('/api/v1/plaza/admin/pending', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user || user.role !== 'admin') return c.json({ error: '需要管理员权限' }, 403)
  const res = await c.env.DB.prepare(
    "SELECT * FROM plaza_items WHERE status = 'pending' ORDER BY created_at ASC LIMIT 100",
  ).all<PlazaRow>()
  return c.json({ items: (res.results || []).map(mapRow) })
})

app.post('/api/v1/plaza/admin/review/:id', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user || user.role !== 'admin') return c.json({ error: '需要管理员权限' }, 403)
  const id = c.req.param('id')
  const body = (await c.req.json().catch(() => ({}))) as { decision?: 'approved' | 'rejected' }
  if (body.decision !== 'approved' && body.decision !== 'rejected') {
    return c.json({ error: 'decision 必须为 approved 或 rejected' }, 400)
  }
  await c.env.DB.prepare('UPDATE plaza_items SET status = ?, updated_at = ? WHERE id = ?')
    .bind(body.decision, new Date().toISOString(), id)
    .run()
  return c.json({ ok: true, id, status: body.decision })
})

// Cross-device non-sensitive asset manifest sync (NEVER accepts plaintext keys or chat logs)
app.get('/api/v1/plaza/sync/manifest', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录' }, 401)
  const row = await c.env.DB.prepare(
    'SELECT device_id, manifest_json, content_hash, updated_at FROM user_asset_manifests WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ device_id: string; manifest_json: string; content_hash: string; updated_at: string }>()
  if (!row) return c.json({ manifest: null })
  return c.json({
    deviceId: row.device_id,
    manifest: safeParseJson(row.manifest_json, {}),
    contentHash: row.content_hash,
    updatedAt: row.updated_at,
  })
})

app.put('/api/v1/plaza/sync/manifest', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user) return c.json({ error: '请先登录' }, 401)
  const body = (await c.req.json().catch(() => ({}))) as {
    deviceId?: string
    manifest?: Record<string, unknown>
  }
  const serialized = JSON.stringify(body.manifest || {})
  // Hard privacy guardrail: reject accidental secret key upload
  if (/sk-[a-zA-Z0-9]{20,}/.test(serialized)) {
    return c.json({ error: '拒绝同步：检测到疑似明文 API Key，云端仅同步非敏感资产清单' }, 400)
  }
  const hash = await sha256Hex(serialized)
  const now = new Date().toISOString()
  await c.env.DB.prepare(
    `INSERT INTO user_asset_manifests(user_id, device_id, manifest_json, content_hash, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       device_id = excluded.device_id,
       manifest_json = excluded.manifest_json,
       content_hash = excluded.content_hash,
       updated_at = excluded.updated_at`,
  )
    .bind(user.id, String(body.deviceId || 'unknown'), serialized, hash, now)
    .run()
  return c.json({ ok: true, contentHash: hash, updatedAt: now })
})

function scrubAccidentalSecrets(raw: string): string {
  return raw
    .replace(/\bsk-[a-zA-Z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bBearer\s+[a-zA-Z0-9._-]{20,}\b/gi, 'Bearer [REDACTED_TOKEN]')
}

// Public + Authenticated User Bug Report & Feedback Endpoint
app.post('/api/v1/plaza/feedback', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    category?: string
    description?: string
    contact?: string
    appVersion?: string
    osInfo?: string
    currentPage?: string
    diagnostics?: Record<string, unknown>
  }

  const category = ['bug', 'feature', 'question'].includes(String(body.category || ''))
    ? String(body.category)
    : 'bug'
  const rawDesc = String(body.description || '').trim()
  if (rawDesc.length < 4) {
    return c.json({ error: '请至少填写 4 个字的问题描述，方便我们排查' }, 400)
  }

  const description = scrubAccidentalSecrets(rawDesc.slice(0, 4000))
  const contact = scrubAccidentalSecrets(String(body.contact || '').trim().slice(0, 200))
  const appVersion = String(body.appVersion || '').trim().slice(0, 40)
  const osInfo = String(body.osInfo || '').trim().slice(0, 120)
  const currentPage = String(body.currentPage || '').trim().slice(0, 64)
  const diagJson = scrubAccidentalSecrets(JSON.stringify(body.diagnostics || {}).slice(0, 4000))

  // Attach verified 66code account identity if logged in (never required so BYOK / login-blocked users can still submit!)
  const user = await verify66codeUser(c.req.header('Authorization'), c.env).catch(() => null)

  const id = crypto.randomUUID()
  const ticketCode = `FB-${id.slice(0, 6).toUpperCase()}`
  const now = new Date().toISOString()

  await c.env.DB.prepare(
    `INSERT INTO plaza_feedback (
      id, ticket_code, category, description, contact, app_version, os_info, current_page,
      user_id, username, user_email, diagnostics_json, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
  )
    .bind(
      id,
      ticketCode,
      category,
      description,
      contact,
      appVersion,
      osInfo,
      currentPage,
      user?.id ?? null,
      user?.username ?? '',
      user?.email ?? '',
      diagJson,
      now,
    )
    .run()

  // Optional operator webhook alert (Feishu / DingTalk / Slack / custom webhook)
  if (c.env.FEEDBACK_WEBHOOK_URL && c.env.FEEDBACK_WEBHOOK_URL.startsWith('https://')) {
    const webhookUrl = c.env.FEEDBACK_WEBHOOK_URL
    const text = `[CodeDeck ${ticketCode}] (${category}) v${appVersion || '?'} | ${osInfo || '?'} | ${currentPage || '?'}\n用户：${user?.username || user?.email || '匿名'} | 联系：${contact || '未填'}\n内容：${description.slice(0, 500)}`
    void fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msg_type: 'text',
        content: { text },
        text,
        ticketCode,
        category,
        description,
      }),
    }).catch(() => {})
  }

  return c.json(
    {
      ok: true,
      id,
      ticketCode,
      message: `反馈已提交（编号 ${ticketCode}），运营团队已收到并会尽快跟进`,
    },
    201,
  )
})

// Admin Feedback Inbox (gated by 66code admin role)
app.get('/api/v1/plaza/admin/feedback', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user || user.role !== 'admin') return c.json({ error: '需要管理员权限' }, 403)
  const status = c.req.query('status')
  const limit = Math.min(200, Math.max(10, Number(c.req.query('limit') || 50)))
  const res = status
    ? await c.env.DB.prepare(
        'SELECT * FROM plaza_feedback WHERE status = ? ORDER BY created_at DESC LIMIT ?',
      )
        .bind(status, limit)
        .all()
    : await c.env.DB.prepare('SELECT * FROM plaza_feedback ORDER BY created_at DESC LIMIT ?')
        .bind(limit)
        .all()
  return c.json({ items: res.results || [] })
})

app.post('/api/v1/plaza/admin/feedback/:id/status', async (c) => {
  const user = await verify66codeUser(c.req.header('Authorization'), c.env)
  if (!user || user.role !== 'admin') return c.json({ error: '需要管理员权限' }, 403)
  const id = c.req.param('id')
  const body = (await c.req.json().catch(() => ({}))) as { status?: string }
  const nextStatus = String(body.status || '')
  if (!['open', 'in_progress', 'resolved', 'closed'].includes(nextStatus)) {
    return c.json({ error: '无效状态' }, 400)
  }
  await c.env.DB.prepare('UPDATE plaza_feedback SET status = ? WHERE id = ?')
    .bind(nextStatus, id)
    .run()
  return c.json({ ok: true, id, status: nextStatus })
})

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Periodic open-source catalog metadata heartbeat (non-blocking via ctx.waitUntil)
    ctx.waitUntil(
      env.DB.prepare("UPDATE plaza_items SET updated_at = ? WHERE source_type = 'seeded'")
        .bind(new Date().toISOString())
        .run(),
    )
  },
}
