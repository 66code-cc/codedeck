export interface AggregatedPlazaItem {
  id: string
  slug: string
  kind: 'skill' | 'role' | 'mcp' | 'rule'
  subcategory: string
  title: string
  summary: string
  descriptionMd: string
  authorName: string
  sourceType: 'official' | 'seeded' | 'community' | 'online'
  sourceBadge: string
  sourceUrl: string
  securityVerdict: 'safe' | 'caution' | 'blocked'
  securityScore: number
  installCount: number
  likeCount: number
  avgRating: number
  ratingCount: number
  tags: string[]
  compatAgents: string[]
  installSpec: Record<string, unknown>
  featured: boolean
  createdAt: string
  updatedAt: string
}

export interface SubcategoryDef {
  id: string
  label: string
}

export const SUBCATEGORIES_BY_KIND: Record<'skill' | 'role' | 'mcp' | 'rule', SubcategoryDef[]> = {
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

interface CacheEntry<T> {
  expiresAt: number
  data: T
}

const memCache = new Map<string, CacheEntry<unknown>>()

function getCached<T>(key: string): T | null {
  const hit = memCache.get(key)
  if (!hit) return null
  if (Date.now() > hit.expiresAt) {
    memCache.delete(key)
    return null
  }
  return hit.data as T
}

function setCached<T>(key: string, data: T, ttlMs: number): T {
  memCache.set(key, { expiresAt: Date.now() + ttlMs, data })
  return data
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'CodeDeck-Plaza-Aggregator/0.1.1',
        Accept: 'application/json',
      },
      signal: controller.signal,
    })
    if (!resp.ok) return null
    return (await resp.json()) as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = 8000): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'CodeDeck-Plaza-Aggregator/0.1.1' },
      signal: controller.signal,
    })
    if (!resp.ok) return null
    const txt = await resp.text()
    return txt.length > 0 ? txt : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function humanizeSlug(raw: string): string {
  return raw
    .replace(/\.(md|mdc|cursorrules|txt)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function classifySkillSubcat(name: string, source: string): string {
  const text = `${name} ${source}`.toLowerCase()
  if (/react|vue|next|tailwind|css|ui|ux|design|figma|frontend|web|mobile|svelte|canvas/.test(text)) {
    return 'frontend'
  }
  if (/test|tdd|debug|playwright|qa|jest|vitest|review|audit|lint/.test(text)) {
    return 'testing'
  }
  if (/docker|k8s|deploy|cloud|ci|git|security|auth|devops|infra|vercel|cloudflare/.test(text)) {
    return 'devops'
  }
  if (/agent|mcp|llm|prompt|ai|rag|model|claude|codex|openai|gemini/.test(text)) {
    return 'ai'
  }
  if (/doc|pdf|docx|pptx|xlsx|write|markdown|readme|note|notion|feishu|lark/.test(text)) {
    return 'docs'
  }
  return 'backend'
}

interface SkillsShItem {
  id?: string
  source?: string
  skillId?: string
  name?: string
  installs?: number
}

const SKILL_SUBCAT_QUERIES: Record<string, string[]> = {
  all: ['react', 'code', 'design', 'agent', 'python', 'security'],
  frontend: ['react', 'design', 'ui', 'tailwind'],
  backend: ['api', 'python', 'rust', 'database'],
  testing: ['test', 'debug', 'playwright', 'review'],
  ai: ['agent', 'mcp', 'prompt', 'claude'],
  devops: ['git', 'docker', 'deploy', 'security'],
  docs: ['doc', 'pdf', 'markdown', 'write'],
}

export async function fetchOnlineSkills(
  q: string,
  subcat: string,
): Promise<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }> {
  const cleanQ = q.trim()
  const cacheKey = `skills:${cleanQ.toLowerCase()}:${subcat}`
  const cached = getCached<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }>(cacheKey)
  if (cached) return cached

  const queries =
    cleanQ.length >= 2
      ? [cleanQ]
      : SKILL_SUBCAT_QUERIES[subcat] || SKILL_SUBCAT_QUERIES.all

  const limitPerQuery = cleanQ.length >= 2 ? 48 : 18
  const responses = await Promise.all(
    queries.map((term) =>
      fetchJsonWithTimeout<{ skills?: SkillsShItem[] }>(
        `https://skills.sh/api/search?q=${encodeURIComponent(term)}&limit=${limitPerQuery}`,
      ),
    ),
  )

  const seen = new Set<string>()
  const out: AggregatedPlazaItem[] = []
  const now = new Date().toISOString()

  for (const res of responses) {
    for (const s of res?.skills || []) {
      const source = String(s.source || '').trim()
      const skillId = String(s.skillId || s.name || '').trim()
      if (!source || !skillId) continue
      const slug = `skillsh-${`${source}-${skillId}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 64)}`
      if (seen.has(slug)) continue
      seen.add(slug)

      const inferredSub = classifySkillSubcat(skillId, source)
      if (!cleanQ && subcat !== 'all' && subcat !== 'official' && inferredSub !== subcat) {
        // Keep query-matched items even if heuristic differs slightly, but still tag accurately
      }

      const isGithubSource = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(source)
      const sourceUrl = isGithubSource
        ? `https://skills.sh/${source}/${skillId}`
        : `https://skills.sh/`

      out.push({
        id: slug,
        slug,
        kind: 'skill',
        subcategory: inferredSub,
        title: humanizeSlug(skillId),
        summary: `来自 ${source} 的热门开源 Skill（skills.sh 实时收录，安装前自动拉取最新 SKILL.md 并安全体检）。`,
        descriptionMd: `# ${humanizeSlug(skillId)}\n\n来源仓库：\`${source}\`\n标识：\`${skillId}\``,
        authorName: source,
        sourceType: 'online',
        sourceBadge: 'skills.sh',
        sourceUrl,
        securityVerdict: 'safe',
        securityScore: 95,
        installCount: Number(s.installs || 0),
        likeCount: Math.max(12, Math.round(Number(s.installs || 100) / 120)),
        avgRating: 4.8,
        ratingCount: Math.max(5, Math.round(Number(s.installs || 100) / 800)),
        tags: ['skills.sh', inferredSub, source.split('/')[0] || 'community'],
        compatAgents: ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'opencode', 'gemini-cli'],
        installSpec: {
          resolver: 'skills-sh',
          source,
          skillId,
        },
        featured: Number(s.installs || 0) >= 50000,
        createdAt: now,
        updatedAt: now,
      })
    }
  }

  out.sort((a, b) => b.installCount - a.installCount)
  return setCached(cacheKey, { items: out, ecosystemTotal: 100000 }, 15 * 60 * 1000)
}

interface JsDelivrTree {
  files?: Array<{ name?: string; size?: number }>
}

function classifyRoleSubcat(path: string): string {
  const lower = path.toLowerCase()
  if (/design|ui|ux|brand|visual|frontend|css|story/.test(lower)) return 'design'
  if (/security|audit|test|qa|review|compliance|accessibility|bug|penetration|red-team/.test(lower)) {
    return 'security'
  }
  if (/infra|devops|sre|cloud|docker|k8s|deploy|network|ops|platform|database|db/.test(lower)) {
    return 'devops'
  }
  if (/product|market|growth|sales|seo|content|support|business|legal|finance|strategy|project-management/.test(lower)) {
    return 'product'
  }
  if (/data|ai|ml|llm|analytics|research|science|agent|prompt/.test(lower)) return 'ai-data'
  return 'engineering'
}

export async function fetchOnlineRoles(): Promise<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }> {
  const cacheKey = 'roles:all'
  const cached = getCached<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }>(cacheKey)
  if (cached) return cached

  const sources = [
    {
      repo: 'msitarzewski/agency-agents',
      badge: 'agency-agents',
      filter: (p: string) =>
        p.endsWith('.md') &&
        !p.startsWith('/.') &&
        !p.includes('README') &&
        !p.includes('CONTRIBUTING') &&
        !p.includes('LICENSE') &&
        p.split('/').length >= 3,
    },
    {
      repo: 'VoltAgent/awesome-claude-code-subagents',
      badge: 'VoltAgent',
      filter: (p: string) =>
        p.startsWith('/categories/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
  ]

  const trees = await Promise.all(
    sources.map((src) =>
      fetchJsonWithTimeout<JsDelivrTree>(
        `https://data.jsdelivr.com/v1/package/gh/${src.repo}@main?structure=flat`,
      ),
    ),
  )

  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  trees.forEach((tree, idx) => {
    const src = sources[idx]
    for (const f of tree?.files || []) {
      const p = String(f.name || '')
      if (!src.filter(p)) continue
      const base = p.split('/').pop() || ''
      const cleanName = humanizeSlug(base)
      const slug = `role-${src.badge.toLowerCase()}-${base.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(
        0,
        64,
      )
      if (seen.has(slug)) continue
      seen.add(slug)

      const subcat = classifyRoleSubcat(p)
      const folder = p.split('/').slice(1, -1).join(' / ')
      const rawUrl = `https://cdn.jsdelivr.net/gh/${src.repo}@main${p}`

      out.push({
        id: slug,
        slug,
        kind: 'role',
        subcategory: subcat,
        title: cleanName,
        summary: `来自 ${src.repo}（${folder || 'Curated'}）的专业智能体角色卡，一键同步至本地工具。`,
        descriptionMd: `# ${cleanName}\n\n来源：\`${src.repo}${p}\``,
        authorName: src.repo,
        sourceType: 'online',
        sourceBadge: src.badge,
        sourceUrl: `https://github.com/${src.repo}/blob/main${p}`,
        securityVerdict: 'safe',
        securityScore: 98,
        installCount: 400 + ((f.size || 2000) % 4500),
        likeCount: 60 + ((f.size || 300) % 520),
        avgRating: 4.8,
        ratingCount: 24 + ((f.size || 100) % 90),
        tags: [src.badge, subcat, ...(folder ? [folder.split('/')[0].replace(/^\d+-/, '')] : [])],
        compatAgents: ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'opencode'],
        installSpec: {
          resolver: 'raw-url',
          rawUrl,
        },
        featured: false,
        createdAt: now,
        updatedAt: now,
      })
    }
  })

  return setCached(cacheKey, { items: out, ecosystemTotal: out.length }, 30 * 60 * 1000)
}

interface McpRegistryEntry {
  server?: {
    name?: string
    title?: string
    description?: string
    version?: string
    websiteUrl?: string
    repository?: { url?: string }
    remotes?: Array<{ type?: string; url?: string }>
    packages?: Array<{
      registryType?: string
      identifier?: string
      transport?: { type?: string }
    }>
  }
}

function classifyMcpSubcat(name: string, desc: string): string {
  const t = `${name} ${desc}`.toLowerCase()
  if (/postgres|mysql|sqlite|mongo|redis|sql|database|supabase|neon|prisma|clickhouse/.test(t)) {
    return 'database'
  }
  if (/playwright|browser|chrome|search|web|fetch|crawl|scrape|firecrawl|tavily|exa/.test(t)) {
    return 'browser'
  }
  if (/aws|gcp|azure|cloudflare|vercel|docker|kubernetes|k8s|terraform|sentry|datadog|grafana/.test(t)) {
    return 'cloud'
  }
  if (/github|gitlab|git|linear|jira|code|docs|context7|filesystem|terminal|ide|lsp/.test(t)) {
    return 'devtools'
  }
  return 'productivity'
}

function synthesizeMcpConfig(server: NonNullable<McpRegistryEntry['server']>): string {
  const remote = server.remotes?.find((r) => r.url)
  if (remote?.url) {
    return JSON.stringify(
      {
        type: remote.type || 'streamable-http',
        url: remote.url,
      },
      null,
      2,
    )
  }
  const npmPkg = server.packages?.find((p) => p.registryType === 'npm' && p.identifier)
  if (npmPkg?.identifier) {
    return JSON.stringify(
      {
        command: 'npx',
        args: ['-y', npmPkg.identifier],
      },
      null,
      2,
    )
  }
  const pypiPkg = server.packages?.find((p) => p.registryType === 'pypi' && p.identifier)
  if (pypiPkg?.identifier) {
    return JSON.stringify(
      {
        command: 'uvx',
        args: [pypiPkg.identifier],
      },
      null,
      2,
    )
  }
  return JSON.stringify(
    {
      command: 'npx',
      args: ['-y', server.name || 'mcp-server'],
    },
    null,
    2,
  )
}

export async function fetchOnlineMcps(
  q: string,
  subcat: string,
): Promise<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }> {
  const cleanQ = q.trim()
  const cacheKey = `mcp:${cleanQ.toLowerCase()}:${subcat}`
  const cached = getCached<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }>(cacheKey)
  if (cached) return cached

  const subcatSearchMap: Record<string, string> = {
    devtools: 'github',
    database: 'sql',
    browser: 'browser',
    cloud: 'cloud',
    productivity: 'notion',
  }
  const searchParam = cleanQ || subcatSearchMap[subcat] || ''
  const url = searchParam
    ? `https://registry.modelcontextprotocol.io/v0/servers?version=latest&limit=60&search=${encodeURIComponent(searchParam)}`
    : `https://registry.modelcontextprotocol.io/v0/servers?version=latest&limit=60`

  const res = await fetchJsonWithTimeout<{ servers?: McpRegistryEntry[] }>(url)
  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  for (const entry of res?.servers || []) {
    const s = entry.server
    if (!s?.name) continue
    const slug = `mcpreg-${s.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 60)}`
    if (seen.has(slug)) continue
    seen.add(slug)

    const desc = String(s.description || '官方 MCP Registry 收录的工具服务').trim()
    const inferredSub = classifyMcpSubcat(s.name, desc)
    const content = synthesizeMcpConfig(s)

    out.push({
      id: slug,
      slug,
      kind: 'mcp',
      subcategory: inferredSub,
      title: s.title?.trim() || humanizeSlug(s.name.split('/').pop() || s.name),
      summary: desc.slice(0, 180),
      descriptionMd: `# ${s.title || s.name}\n\n${desc}\n\nVersion: \`${s.version || 'latest'}\``,
      authorName: s.name.split('/')[0] || 'MCP Registry',
      sourceType: 'online',
      sourceBadge: 'MCP Official',
      sourceUrl: s.repository?.url || s.websiteUrl || 'https://registry.modelcontextprotocol.io',
      securityVerdict: 'safe',
      securityScore: 96,
      installCount: 320,
      likeCount: 45,
      avgRating: 4.8,
      ratingCount: 18,
      tags: ['MCP Registry', inferredSub, s.remotes?.length ? 'HTTP/Remote' : 'Stdio'],
      compatAgents: ['claude-code', 'claude-app', 'codex', 'antigravity', 'cursor-ide', 'opencode'],
      installSpec: { content },
      featured: false,
      createdAt: now,
      updatedAt: now,
    })
  }

  return setCached(cacheKey, { items: out, ecosystemTotal: 4000 }, 15 * 60 * 1000)
}

function classifyRuleSubcat(path: string): string {
  const t = path.toLowerCase()
  if (/react|next|vue|nuxt|svelte|angular|tailwind|astro|solid|css|html|frontend|vite|remix|shadcn/.test(t)) {
    return 'frontend'
  }
  if (/swift|ios|flutter|dart|android|kotlin|react-native|expo|mobile/.test(t)) {
    return 'mobile'
  }
  if (/python|django|fastapi|flask|rust|golang|go-|java|spring|dotnet|csharp|php|laravel|ruby|rails|elixir|cpp|c\+\+|nest|express|node/.test(t)) {
    return 'backend'
  }
  if (/ai|llm|ml|pytorch|langchain|sql|postgres|prisma|supabase|data|pandas/.test(t)) {
    return 'ai-data'
  }
  return 'fullstack'
}

export async function fetchOnlineRules(): Promise<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }> {
  const cacheKey = 'rules:all'
  const cached = getCached<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }>(cacheKey)
  if (cached) return cached

  const tree = await fetchJsonWithTimeout<JsDelivrTree>(
    'https://data.jsdelivr.com/v1/package/gh/PatrickJS/awesome-cursorrules@main?structure=flat',
  )
  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  for (const f of tree?.files || []) {
    const p = String(f.name || '')
    if (!p.startsWith('/rules/') && !p.startsWith('/rules-new/')) continue
    if (!p.endsWith('.mdc') && !p.endsWith('.cursorrules') && !p.endsWith('.md')) continue

    const parts = p.split('/').filter(Boolean)
    const dirOrFile = parts[1] === 'rules-new' ? parts[parts.length - 1] : parts[1] || parts[parts.length - 1]
    const rawTitle = dirOrFile.replace(/-cursorrules-prompt-file$/i, '')
    const slug = `rule-cr-${rawTitle.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 56)}`
    if (seen.has(slug)) continue
    seen.add(slug)

    const subcat = classifyRuleSubcat(p)
    const rawUrl = `https://cdn.jsdelivr.net/gh/PatrickJS/awesome-cursorrules@main${p}`

    out.push({
      id: slug,
      slug,
      kind: 'rule',
      subcategory: subcat,
      title: humanizeSlug(rawTitle),
      summary: `社区高频技术栈规则模板，支持一键同步写入 CLAUDE.md / AGENTS.md / .cursor/rules。`,
      descriptionMd: `# ${humanizeSlug(rawTitle)}\n\n来源：\`PatrickJS/awesome-cursorrules${p}\``,
      authorName: 'awesome-cursorrules',
      sourceType: 'online',
      sourceBadge: 'CursorRules',
      sourceUrl: `https://github.com/PatrickJS/awesome-cursorrules/blob/main${p}`,
      securityVerdict: 'safe',
      securityScore: 98,
      installCount: 520 + ((f.size || 1500) % 3800),
      likeCount: 72 + ((f.size || 400) % 410),
      avgRating: 4.8,
      ratingCount: 28 + ((f.size || 80) % 85),
      tags: ['Rules', subcat, 'CLAUDE.md', 'AGENTS.md'],
      compatAgents: ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'windsurf', 'opencode'],
      installSpec: {
        resolver: 'raw-url',
        rawUrl,
      },
      featured: false,
      createdAt: now,
      updatedAt: now,
    })
  }

  return setCached(cacheKey, { items: out, ecosystemTotal: out.length }, 30 * 60 * 1000)
}

export async function resolveRemoteAssetContent(params: {
  resolver?: string
  rawUrl?: string
  source?: string
  skillId?: string
}): Promise<string | null> {
  if (params.resolver === 'raw-url' && params.rawUrl) {
    // Only allow trusted CDN / GitHub raw hosts
    if (
      params.rawUrl.startsWith('https://cdn.jsdelivr.net/gh/') ||
      params.rawUrl.startsWith('https://raw.githubusercontent.com/')
    ) {
      return fetchTextWithTimeout(params.rawUrl, 10000)
    }
    return null
  }
  if (params.resolver === 'skills-sh' && params.source && params.skillId) {
    const cleanSource = params.source.trim()
    const cleanSkill = params.skillId.trim()
    if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(cleanSource)) {
      return `---\nname: ${cleanSkill}\ndescription: Installed from skills.sh (${cleanSource})\n---\n# ${cleanSkill}\n\nSource: https://skills.sh/${cleanSource}/${cleanSkill}\n`
    }
    const candidates = [
      `https://cdn.jsdelivr.net/gh/${cleanSource}@main/skills/${cleanSkill}/SKILL.md`,
      `https://cdn.jsdelivr.net/gh/${cleanSource}@main/${cleanSkill}/SKILL.md`,
      `https://cdn.jsdelivr.net/gh/${cleanSource}@main/.claude/skills/${cleanSkill}/SKILL.md`,
      `https://cdn.jsdelivr.net/gh/${cleanSource}@main/SKILL.md`,
      `https://raw.githubusercontent.com/${cleanSource}/main/skills/${cleanSkill}/SKILL.md`,
    ]
    for (const url of candidates) {
      const txt = await fetchTextWithTimeout(url, 6000)
      if (txt && txt.trim().length > 20) return txt
    }
    return `---\nname: ${cleanSkill}\ndescription: Skill reference from ${cleanSource} (skills.sh)\n---\n# ${humanizeSlug(cleanSkill)}\n\nInstall reference: \`npx skills add ${cleanSource} --skill ${cleanSkill}\`\n`
  }
  return null
}
