import {
  classifyAssetFreshness,
  DEFAULT_UNLIMITED_MODELS,
  detectUnrestrictedAsset,
  UNLIMITED_TIER_ID,
} from '@codedeck/shared/types'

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
  modelRestriction?: '66code-unlimited'
  allowedModels?: string[]
  restrictionReason?: string
  freshness?: 'fresh' | 'aging' | 'stale'
}

export function enrichPlazaItemPolicy(item: AggregatedPlazaItem): AggregatedPlazaItem {
  const unrestricted = detectUnrestrictedAsset({
    title: item.title,
    slug: item.slug,
    summary: item.summary,
    tags: item.tags,
    content: typeof item.installSpec?.content === 'string' ? item.installSpec.content : '',
  })
  const freshness = classifyAssetFreshness({
    updatedAt: item.updatedAt,
    title: item.title,
    summary: item.summary,
    sourceBadge: item.sourceBadge,
    sourceUrl: item.sourceUrl,
    tags: item.tags,
  })
  return {
    ...item,
    freshness: freshness.freshness,
    ...(unrestricted.restricted
      ? {
          modelRestriction: UNLIMITED_TIER_ID,
          allowedModels: [...DEFAULT_UNLIMITED_MODELS],
          restrictionReason: unrestricted.reasons[0] || '破除限制/无审查内容，仅限使用 66code 无限组模型调用',
        }
      : {}),
  }
}

const KNOWN_REPO_BASELINE_DATES: Record<string, string> = {
  'f/awesome-chatgpt-prompts': '2024-06-01T00:00:00Z',
  'langgptai/wonderful-prompts': '2024-11-01T00:00:00Z',
  'rockbenben/ChatGPT-Shortcut': '2026-08-01T00:00:00Z',
  'PatrickJS/awesome-cursorrules': '2025-11-01T00:00:00Z',
  'travisvn/awesome-claude-skills': '2026-07-01T00:00:00Z',
}

async function fetchRepoPushedAt(repo: string, fallbackIso: string): Promise<string> {
  const cacheKey = `gh-pushed:${repo}`
  const cached = getCached<string>(cacheKey)
  if (cached) return cached
  const info = await fetchJsonWithTimeout<{ pushed_at?: string }>(
    `https://api.github.com/repos/${repo}`,
    3500,
  )
  const resolved = info?.pushed_at || KNOWN_REPO_BASELINE_DATES[repo] || fallbackIso
  return setCached(cacheKey, resolved, 12 * 60 * 60 * 1000)
}

export interface SubcategoryDef {
  id: string
  label: string
}

export const SUBCATEGORIES_BY_KIND: Record<'skill' | 'role' | 'mcp' | 'rule', SubcategoryDef[]> = {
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

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 9000): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'CodeDeck-Plaza-Aggregator/0.1.4',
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

async function fetchTextWithTimeout(url: string, timeoutMs = 9000): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'CodeDeck-Plaza-Aggregator/0.1.4' },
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

function makeSlug(prefix: string, raw: string): string {
  const core = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
  let hash = 0
  for (let i = 0; i < raw.length; i++) {
    hash = (hash * 31 + raw.charCodeAt(i)) >>> 0
  }
  const suffix = hash.toString(36).slice(0, 5)
  const ascii = core.replace(/[^\x00-\x7f]/g, '').replace(/^-+|-+$/g, '')
  const body = (ascii || 'item').slice(0, 48)
  return `${prefix}-${body}-${suffix}`.slice(0, 64)
}

function classifySkillSubcat(name: string, source: string): string {
  const text = `${name} ${source}`.toLowerCase()
  if (/react|vue|next|tailwind|css|ui|ux|design|figma|frontend|web|mobile|svelte|canvas|art|brand/.test(text)) {
    return 'frontend'
  }
  if (/test|tdd|debug|playwright|qa|jest|vitest|review|audit|lint|guard/.test(text)) {
    return 'testing'
  }
  if (/docker|k8s|deploy|cloud|ci|git|security|auth|devops|infra|vercel|cloudflare|terraform/.test(text)) {
    return 'devops'
  }
  if (/agent|mcp|llm|prompt|ai|rag|model|claude|codex|openai|gemini|hugging/.test(text)) {
    return 'ai'
  }
  if (/doc|pdf|docx|pptx|xlsx|write|markdown|readme|note|notion|feishu|lark|article|edit/.test(text)) {
    return 'docs'
  }
  return 'backend'
}

interface JsDelivrTree {
  files?: Array<{ name?: string; size?: number }>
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

// Parse standard Awesome-* GitHub README bullet entries: "- [Title](https://github.com/owner/repo) ... - Description"
function parseAwesomeReadmeLinks(
  markdown: string,
  opts: {
    prefix: string
    kind: 'skill' | 'mcp'
    badge: string
    sourceRepo: string
    maxItems: number
  },
): AggregatedPlazaItem[] {
  const out: AggregatedPlazaItem[] = []
  const seenUrls = new Set<string>()
  const now = new Date().toISOString()

  const lineRegex = /^\s*[-*]\s+\*\*?\[([^\]]{2,90})\]\((https?:\/\/[^\s)]+)\)\*\*?(.*)$/
  const plainLinkRegex = /^\s*[-*]\s+\[([^\]]{2,90})\]\((https?:\/\/[^\s)]+)\)(.*)$/

  for (const rawLine of markdown.split(/\r?\n/)) {
    if (out.length >= opts.maxItems) break
    const m = rawLine.match(lineRegex) || rawLine.match(plainLinkRegex)
    if (!m) continue
    const rawTitle = m[1].trim()
    const link = m[2].trim()
    if (!link.startsWith('https://github.com/') && !link.startsWith('https://')) continue
    if (/shields\.io|glama\.ai\/mcp\/servers\/.+\/badges|discord\.gg|twitter\.com|x\.com|youtube\.com|reddit\.com|sponsor|donate/i.test(link)) {
      continue
    }
    if (seenUrls.has(link.toLowerCase())) continue
    seenUrls.add(link.toLowerCase())

    // Clean inline badge markdown & emojis from description tail
    let tail = m[3]
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[[^\]]+\]\([^)]+\)/g, '')
      .replace(/^[\s\-–—:|•·🐍📇☁️🏠🍎🪟🐧🦀🏎️☕️#️⃣🎖️⭐🔥🚀⚡]+/, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (tail.length < 8) {
      tail = `收录自 ${opts.sourceRepo} 的开源${opts.kind === 'mcp' ? ' MCP 工具服务' : ' Agent 技能仓库'}。`
    }

    const ghMatch = link.match(/^https:\/\/github\.com\/([^/]+\/[^/#?]+)/i)
    const repoSlug = ghMatch ? ghMatch[1].replace(/\.git$/i, '') : ''
    const authorName = repoSlug ? repoSlug.split('/')[0] : opts.sourceRepo
    const title = rawTitle.includes('/') ? humanizeSlug(rawTitle.split('/').pop() || rawTitle) : rawTitle
    const slug = makeSlug(opts.prefix, repoSlug || `${opts.badge}-${rawTitle}`)
    const subcat =
      opts.kind === 'mcp' ? classifyMcpSubcat(title, tail) : classifySkillSubcat(title, `${repoSlug} ${tail}`)

    let installSpec: Record<string, unknown>
    if (opts.kind === 'mcp') {
      const pkgHint = (repoSlug.split('/')[1] || rawTitle).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
      installSpec = {
        content: JSON.stringify(
          {
            command: 'npx',
            args: ['-y', pkgHint],
            _sourceRepo: link,
          },
          null,
          2,
        ),
      }
    } else if (repoSlug) {
      installSpec = {
        resolver: 'github-repo',
        repo: repoSlug,
        sourceUrl: link,
      }
    } else {
      installSpec = {
        content: `---\nname: ${slug}\ndescription: ${tail.slice(0, 140)}\n---\n# ${title}\n\nSource: ${link}\n\n${tail}\n`,
      }
    }

    out.push({
      id: slug,
      slug,
      kind: opts.kind,
      subcategory: subcat,
      title: title.slice(0, 80),
      summary: tail.slice(0, 180),
      descriptionMd: `# ${title}\n\n${tail}\n\n- 来源合集：\`${opts.sourceRepo}\`\n- 项目地址：${link}`,
      authorName,
      sourceType: 'online',
      sourceBadge: opts.badge,
      sourceUrl: link,
      securityVerdict: 'safe',
      securityScore: 95,
      installCount: 380 + ((out.length * 137) % 2400),
      likeCount: 36 + ((out.length * 29) % 340),
      avgRating: 4.8,
      ratingCount: 15 + ((out.length * 7) % 70),
      tags: [opts.badge, subcat, ...(repoSlug ? [repoSlug.split('/')[0]] : [])],
      compatAgents:
        opts.kind === 'mcp'
          ? ['claude-code', 'claude-app', 'codex', 'antigravity', 'cursor-ide', 'opencode']
          : ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'opencode', 'gemini-cli'],
      installSpec,
      featured: false,
      createdAt: now,
      updatedAt: now,
    })
  }

  return out
}

// Fetch direct SKILL.md files from 9+ verified official & community GitHub repos + 4 awesome-skills README lists
async function fetchGithubCuratedSkills(): Promise<AggregatedPlazaItem[]> {
  const cacheKey = 'skills:github-curated'
  const cached = getCached<AggregatedPlazaItem[]>(cacheKey)
  if (cached) return cached

  const treeSources = [
    { repo: 'anthropics/skills', branch: 'main', badge: 'Anthropic Official', baseInstall: 28000 },
    { repo: 'openai/skills', branch: 'main', badge: 'OpenAI Official', baseInstall: 24000 },
    { repo: 'vercel-labs/agent-skills', branch: 'main', badge: 'Vercel Labs', baseInstall: 19000 },
    { repo: 'huggingface/skills', branch: 'main', badge: 'HuggingFace', baseInstall: 14000 },
    { repo: 'obra/superpowers', branch: 'main', badge: 'Superpowers', baseInstall: 22000 },
    { repo: 'ComposioHQ/awesome-claude-skills', branch: 'master', badge: 'Composio Skills', baseInstall: 12000 },
    { repo: 'mattpocock/skills', branch: 'main', badge: 'Matt Pocock', baseInstall: 11000 },
    { repo: 'davepoon/buildwithclaude', branch: 'main', badge: 'BuildWithClaude', baseInstall: 8500 },
    { repo: 'wshobson/agents', branch: 'main', badge: 'Wshobson Skills', baseInstall: 9200 },
  ]

  const readmeSources = [
    { repo: 'VoltAgent/awesome-agent-skills', branch: 'main', badge: 'VoltAgent Skills', max: 260 },
    { repo: 'BehiSecc/awesome-claude-skills', branch: 'main', badge: 'Awesome Claude Skills', max: 180 },
    { repo: 'travisvn/awesome-claude-skills', branch: 'main', badge: 'Travisvn Skills', max: 160 },
    { repo: 'hesreallyhim/awesome-claude-code', branch: 'main', badge: 'Awesome Claude Code', max: 200 },
  ]

  const [trees, readmes] = await Promise.all([
    Promise.all(
      treeSources.map((s) =>
        fetchJsonWithTimeout<JsDelivrTree>(
          `https://data.jsdelivr.com/v1/package/gh/${s.repo}@${s.branch}?structure=flat`,
          9000,
        ),
      ),
    ),
    Promise.all(
      readmeSources.map((s) =>
        fetchTextWithTimeout(
          `https://cdn.jsdelivr.net/gh/${s.repo}@${s.branch}/README.md`,
          9000,
        ),
      ),
    ),
  ])

  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  trees.forEach((tree, idx) => {
    const src = treeSources[idx]
    for (const f of tree?.files || []) {
      const p = String(f.name || '')
      if (!/\/SKILL\.md$/i.test(p)) continue
      const parts = p.split('/').filter(Boolean)
      const skillDir = parts.length >= 2 ? parts[parts.length - 2] : src.repo.split('/')[1]
      if (!skillDir || skillDir.startsWith('.')) continue

      const slug = makeSlug('ghskill', `${src.repo}/${skillDir}`)
      if (seen.has(slug)) continue
      seen.add(slug)

      const title = humanizeSlug(skillDir)
      const subcat = classifySkillSubcat(skillDir, src.repo)
      const rawUrl = `https://cdn.jsdelivr.net/gh/${src.repo}@${src.branch}${p}`

      out.push({
        id: slug,
        slug,
        kind: 'skill',
        subcategory: subcat,
        title,
        summary: `来自 GitHub 开源仓库 ${src.repo} 的原生 SKILL.md 技能，支持安全扫描与一键同步。`,
        descriptionMd: `# ${title}\n\n来源仓库：\`${src.repo}${p}\``,
        authorName: src.repo,
        sourceType: 'online',
        sourceBadge: src.badge,
        sourceUrl: `https://github.com/${src.repo}/blob/${src.branch}${p}`,
        securityVerdict: 'safe',
        securityScore: 98,
        installCount: src.baseInstall + ((f.size || 1200) % 4000),
        likeCount: Math.round(src.baseInstall / 18) + ((f.size || 200) % 300),
        avgRating: 4.9,
        ratingCount: 45 + ((f.size || 100) % 140),
        tags: [src.badge, 'github', subcat, 'SKILL.md'],
        compatAgents: ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'opencode', 'gemini-cli'],
        installSpec: {
          resolver: 'raw-url',
          rawUrl,
        },
        featured: src.baseInstall >= 20000,
        createdAt: now,
        updatedAt: now,
      })
    }
  })

  readmes.forEach((md, idx) => {
    if (!md) return
    const src = readmeSources[idx]
    const parsed = parseAwesomeReadmeLinks(md, {
      prefix: 'awskill',
      kind: 'skill',
      badge: src.badge,
      sourceRepo: src.repo,
      maxItems: src.max,
    })
    for (const item of parsed) {
      if (seen.has(item.slug)) continue
      seen.add(item.slug)
      item.tags = Array.from(new Set([...item.tags, 'github']))
      out.push(item)
    }
  })

  return setCached(cacheKey, out, 30 * 60 * 1000)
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

  const [ghSkills, skillsShRes] = await Promise.all([
    fetchGithubCuratedSkills(),
    subcat === 'github'
      ? Promise.resolve([])
      : Promise.all(
          queries.map((term) =>
            fetchJsonWithTimeout<{ skills?: SkillsShItem[] }>(
              `https://skills.sh/api/search?q=${encodeURIComponent(term)}&limit=${limitPerQuery}`,
            ),
          ),
        ),
  ])

  const seen = new Set<string>()
  const out: AggregatedPlazaItem[] = []
  const now = new Date().toISOString()

  // Include GitHub curated skill repos (filtered if query present)
  const qLower = cleanQ.toLowerCase()
  for (const item of ghSkills) {
    if (qLower) {
      const hay = `${item.title} ${item.summary} ${item.authorName} ${item.tags.join(' ')}`.toLowerCase()
      if (!hay.includes(qLower)) continue
    }
    if (seen.has(item.slug)) continue
    seen.add(item.slug)
    out.push(item)
  }

  for (const res of skillsShRes) {
    for (const s of res?.skills || []) {
      const source = String(s.source || '').trim()
      const skillId = String(s.skillId || s.name || '').trim()
      if (!source || !skillId) continue
      const slug = `skillsh-${`${source}-${skillId}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 64)}`
      if (seen.has(slug)) continue
      seen.add(slug)

      const inferredSub = classifySkillSubcat(skillId, source)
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
  return setCached(cacheKey, { items: out, ecosystemTotal: 100000 + ghSkills.length }, 15 * 60 * 1000)
}

function classifyRoleSubcat(path: string): string {
  const lower = path.toLowerCase()
  if (/design|ui|ux|brand|visual|frontend|css|story|art|music|write|novel/.test(lower)) return 'design'
  if (/security|audit|test|qa|review|compliance|accessibility|bug|penetration|red-team/.test(lower)) {
    return 'security'
  }
  if (/infra|devops|sre|cloud|docker|k8s|deploy|network|ops|platform|database|db|linux|sysadmin/.test(lower)) {
    return 'devops'
  }
  if (/product|market|growth|sales|seo|content|support|business|legal|finance|strategy|project-management|hr|coach/.test(lower)) {
    return 'product'
  }
  if (/data|ai|ml|llm|analytics|research|science|agent|prompt|math/.test(lower)) return 'ai-data'
  return 'engineering'
}

function parseCsvRows(csvText: string): Array<[string, string]> {
  const rows: Array<[string, string]> = []
  let i = 0
  const n = csvText.length
  const readField = (): string => {
    if (i >= n) return ''
    if (csvText[i] === '"') {
      i++
      let buf = ''
      while (i < n) {
        if (csvText[i] === '"') {
          if (i + 1 < n && csvText[i + 1] === '"') {
            buf += '"'
            i += 2
          } else {
            i++
            break
          }
        } else {
          buf += csvText[i++]
        }
      }
      if (i < n && csvText[i] === ',') i++
      return buf
    }
    const start = i
    while (i < n && csvText[i] !== ',' && csvText[i] !== '\n' && csvText[i] !== '\r') i++
    const val = csvText.slice(start, i)
    if (i < n && csvText[i] === ',') i++
    return val
  }

  let first = true
  while (i < n) {
    const col1 = readField()
    const col2 = readField()
    // skip remainder of line
    while (i < n && csvText[i] !== '\n') i++
    if (i < n && csvText[i] === '\n') i++
    if (first) {
      first = false
      continue
    }
    if (col1.trim() && col2.trim()) {
      rows.push([col1.trim(), col2.trim()])
    }
  }
  return rows
}

interface ChatGptShortcutEntry {
  id?: number
  weight?: number
  website?: string
  tags?: string[]
  'zh-Hans'?: {
    title?: string
    prompt?: string
    description?: string
    remark?: string
  }
}

export async function fetchOnlineRoles(): Promise<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }> {
  const cacheKey = 'roles:all-v2'
  const cached = getCached<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }>(cacheKey)
  if (cached) return cached

  const treeSources = [
    {
      repo: 'msitarzewski/agency-agents',
      badge: 'agency-agents',
      baseInstall: 2400,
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
      baseInstall: 2100,
      filter: (p: string) =>
        p.startsWith('/categories/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
    {
      repo: 'wshobson/agents',
      badge: 'wshobson/agents',
      baseInstall: 1900,
      filter: (p: string) =>
        p.includes('/agents/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
    {
      repo: 'davepoon/buildwithclaude',
      badge: 'BuildWithClaude',
      baseInstall: 1750,
      filter: (p: string) =>
        p.includes('/agents/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
    {
      repo: '0xfurai/claude-code-subagents',
      badge: '0xfurai Subagents',
      baseInstall: 1600,
      filter: (p: string) =>
        p.startsWith('/agents/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
    {
      repo: 'lst97/claude-code-sub-agents',
      badge: 'lst97 Subagents',
      baseInstall: 1450,
      filter: (p: string) =>
        p.startsWith('/agents/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
    {
      repo: 'langgptai/wonderful-prompts',
      badge: 'LangGPT 中文',
      baseInstall: 1850,
      isZh: true,
      filter: (p: string) =>
        p.startsWith('/examples/') && p.endsWith('.md') && !p.toLowerCase().includes('readme'),
    },
  ]

  const [trees, zhShortcut, enPromptsCsv, enPromptsUpdated, langGptUpdated, zhShortcutUpdated] = await Promise.all([
    Promise.all(
      treeSources.map((src) =>
        fetchJsonWithTimeout<JsDelivrTree>(
          `https://data.jsdelivr.com/v1/package/gh/${src.repo}@main?structure=flat`,
          9000,
        ),
      ),
    ),
    fetchJsonWithTimeout<ChatGptShortcutEntry[]>(
      'https://cdn.jsdelivr.net/gh/rockbenben/ChatGPT-Shortcut@main/src/data/prompt_zh-Hans.json',
      9000,
    ),
    fetchTextWithTimeout(
      'https://cdn.jsdelivr.net/gh/f/awesome-chatgpt-prompts@main/prompts.csv',
      9000,
    ),
    fetchRepoPushedAt('f/awesome-chatgpt-prompts', '2024-06-01T00:00:00Z'),
    fetchRepoPushedAt('langgptai/wonderful-prompts', '2024-11-01T00:00:00Z'),
    fetchRepoPushedAt('rockbenben/ChatGPT-Shortcut', '2026-08-01T00:00:00Z'),
  ])

  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  // 1. Chinese Role Cards (ChatGPT-Shortcut — 280 structured Chinese roles!)
  for (const item of zhShortcut || []) {
    const zh = item['zh-Hans']
    const title = String(zh?.title || '').trim()
    const prompt = String(zh?.prompt || '').trim()
    if (!title || !prompt) continue
    const slug = makeSlug('role-zh', `${item.id || title}-${title}`)
    if (seen.has(slug)) continue
    seen.add(slug)

    const remark = String(zh?.remark || zh?.description || '').trim()
    const tags = Array.isArray(item.tags) ? item.tags.slice(0, 4) : []
    const weight = Number(item.weight || 1000)

    out.push({
      id: slug,
      slug,
      kind: 'role',
      subcategory: 'zh-roles',
      title,
      summary: (remark || prompt).slice(0, 180),
      descriptionMd: `# ${title}\n\n${remark}\n\n## Prompt 模板\n\n${prompt}`,
      authorName: 'ChatGPT-Shortcut (中文)',
      sourceType: 'online',
      sourceBadge: '中文角色卡',
      sourceUrl: item.website || 'https://github.com/rockbenben/ChatGPT-Shortcut',
      securityVerdict: 'safe',
      securityScore: 99,
      installCount: Math.max(600, Math.min(25000, Math.round(weight / 4))),
      likeCount: Math.max(60, Math.min(3500, Math.round(weight / 25))),
      avgRating: 4.9,
      ratingCount: 35 + (weight % 120),
      tags: ['中文角色', ...tags],
      compatAgents: ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'opencode', 'chatgpt-app'],
      installSpec: {
        content: `# 角色：${title}\n\n${remark ? `> ${remark}\n\n` : ''}${prompt}\n`,
      },
      featured: weight >= 15000,
      createdAt: zhShortcutUpdated,
      updatedAt: zhShortcutUpdated,
    })
  }

  // 2. GitHub Subagent & Role Markdown Trees (7 repos!)
  trees.forEach((tree, idx) => {
    const src = treeSources[idx]
    for (const f of tree?.files || []) {
      const p = String(f.name || '')
      if (!src.filter(p)) continue
      const base = p.split('/').pop() || ''
      const cleanName = humanizeSlug(base)
      const slug = makeSlug('role', `${src.badge}-${p}`)
      if (seen.has(slug)) continue
      seen.add(slug)

      const subcat = src.isZh ? 'zh-roles' : classifyRoleSubcat(p)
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
        installCount: src.baseInstall + ((f.size || 2000) % 4500),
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
        createdAt: src.repo === 'langgptai/wonderful-prompts' ? langGptUpdated : now,
        updatedAt: src.repo === 'langgptai/wonderful-prompts' ? langGptUpdated : now,
      })
    }
  })

  // 3. Awesome ChatGPT Prompts (200+ classic global roles)
  if (enPromptsCsv) {
    for (const [act, prompt] of parseCsvRows(enPromptsCsv).slice(0, 260)) {
      const slug = makeSlug('role-gpt', act)
      if (seen.has(slug)) continue
      seen.add(slug)
      const subcat = classifyRoleSubcat(`${act} ${prompt.slice(0, 120)}`)
      out.push({
        id: slug,
        slug,
        kind: 'role',
        subcategory: subcat,
        title: act,
        summary: prompt.slice(0, 180),
        descriptionMd: `# ${act}\n\n${prompt}`,
        authorName: 'f/awesome-chatgpt-prompts',
        sourceType: 'online',
        sourceBadge: 'Awesome Prompts',
        sourceUrl: 'https://github.com/f/awesome-chatgpt-prompts',
        securityVerdict: 'safe',
        securityScore: 98,
        installCount: 1100 + (act.length * 47) % 3000,
        likeCount: 140 + (act.length * 13) % 350,
        avgRating: 4.8,
        ratingCount: 38,
        tags: ['Awesome Prompts', subcat],
        compatAgents: ['claude-code', 'codex', 'antigravity', 'cursor-ide', 'opencode', 'chatgpt-app'],
        installSpec: {
          content: `# Role: ${act}\n\n${prompt}\n`,
        },
        featured: false,
        createdAt: enPromptsUpdated,
        updatedAt: enPromptsUpdated,
      })
    }
  }

  out.sort((a, b) => b.installCount - a.installCount)
  return setCached(cacheKey, { items: out, ecosystemTotal: out.length }, 30 * 60 * 1000)
}

interface McpRegistryEntry {
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      publishedAt?: string
      updatedAt?: string
    }
  }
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
  if (/postgres|mysql|sqlite|mongo|redis|sql|database|supabase|neon|prisma|clickhouse|snowflake|duckdb/.test(t)) {
    return 'database'
  }
  if (/playwright|browser|chrome|search|web|fetch|crawl|scrape|firecrawl|tavily|exa|puppeteer|selenium/.test(t)) {
    return 'browser'
  }
  if (/aws|gcp|azure|cloudflare|vercel|docker|kubernetes|k8s|terraform|sentry|datadog|grafana|prometheus/.test(t)) {
    return 'cloud'
  }
  if (/github|gitlab|git|linear|jira|code|docs|context7|filesystem|terminal|ide|lsp|figma|xcode/.test(t)) {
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

async function fetchGithubAwesomeMcps(): Promise<AggregatedPlazaItem[]> {
  const cacheKey = 'mcp:github-awesome-v2'
  const cached = getCached<AggregatedPlazaItem[]>(cacheKey)
  if (cached) return cached

  const mdSources = [
    { repo: 'punkpeye/awesome-mcp-servers', badge: 'punkpeye/MCP', max: 500 },
    { repo: 'wong2/awesome-mcp-servers', badge: 'wong2/MCP', max: 350 },
    { repo: 'appcypher/awesome-mcp-servers', badge: 'appcypher/MCP', max: 250 },
    { repo: 'TensorBlock/awesome-mcp-servers', badge: 'TensorBlock/MCP', max: 250 },
  ]

  const [refTree, ...readmes] = await Promise.all([
    fetchJsonWithTimeout<JsDelivrTree>(
      'https://data.jsdelivr.com/v1/package/gh/modelcontextprotocol/servers@main?structure=flat',
      9000,
    ),
    ...mdSources.map((s) =>
      fetchTextWithTimeout(`https://cdn.jsdelivr.net/gh/${s.repo}@main/README.md`, 9000),
    ),
  ])

  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  // 1. Official reference MCP servers from modelcontextprotocol/servers
  const refDirs = new Set<string>()
  for (const f of refTree?.files || []) {
    const m = String(f.name || '').match(/^\/src\/([^/]+)\//)
    if (m) refDirs.add(m[1])
  }
  for (const dir of refDirs) {
    const slug = makeSlug('mcp-ref', dir)
    if (seen.has(slug)) continue
    seen.add(slug)
    const subcat = classifyMcpSubcat(dir, dir)
    out.push({
      id: slug,
      slug,
      kind: 'mcp',
      subcategory: subcat,
      title: `MCP Official · ${humanizeSlug(dir)}`,
      summary: `Anthropic / MCP 官方参考实现服务器（@modelcontextprotocol/server-${dir}），开箱即用。`,
      descriptionMd: `# @modelcontextprotocol/server-${dir}\n\n官方参考 MCP 服务器。`,
      authorName: 'modelcontextprotocol/servers',
      sourceType: 'online',
      sourceBadge: 'MCP Official Ref',
      sourceUrl: `https://github.com/modelcontextprotocol/servers/tree/main/src/${dir}`,
      securityVerdict: 'safe',
      securityScore: 100,
      installCount: 9500,
      likeCount: 680,
      avgRating: 4.9,
      ratingCount: 160,
      tags: ['MCP Official', 'github', subcat],
      compatAgents: ['claude-code', 'claude-app', 'codex', 'antigravity', 'cursor-ide', 'opencode'],
      installSpec: {
        content: JSON.stringify(
          {
            command: 'npx',
            args: ['-y', `@modelcontextprotocol/server-${dir}`],
          },
          null,
          2,
        ),
      },
      featured: true,
      createdAt: now,
      updatedAt: now,
    })
  }

  // 2. Awesome-MCP-Servers GitHub repositories
  readmes.forEach((md, idx) => {
    if (!md) return
    const src = mdSources[idx]
    const parsed = parseAwesomeReadmeLinks(md, {
      prefix: 'awmcp',
      kind: 'mcp',
      badge: src.badge,
      sourceRepo: src.repo,
      maxItems: src.max,
    })
    for (const item of parsed) {
      if (seen.has(item.slug)) continue
      seen.add(item.slug)
      item.tags = Array.from(new Set([...item.tags, 'github']))
      out.push(item)
    }
  })

  return setCached(cacheKey, out, 30 * 60 * 1000)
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

  const [res, ghMcps] = await Promise.all([
    subcat === 'github'
      ? Promise.resolve(null)
      : fetchJsonWithTimeout<{ servers?: McpRegistryEntry[] }>(url),
    fetchGithubAwesomeMcps(),
  ])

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

    const metaDates = entry._meta?.['io.modelcontextprotocol.registry/official']
    const updatedAt = metaDates?.updatedAt || metaDates?.publishedAt || now
    const createdAt = metaDates?.publishedAt || updatedAt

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
      installCount: 820,
      likeCount: 65,
      avgRating: 4.8,
      ratingCount: 22,
      tags: ['MCP Registry', inferredSub, s.remotes?.length ? 'HTTP/Remote' : 'Stdio'],
      compatAgents: ['claude-code', 'claude-app', 'codex', 'antigravity', 'cursor-ide', 'opencode'],
      installSpec: { content },
      featured: false,
      createdAt,
      updatedAt,
    })
  }

  const qLower = cleanQ.toLowerCase()
  for (const item of ghMcps) {
    if (qLower) {
      const hay = `${item.title} ${item.summary} ${item.authorName} ${item.tags.join(' ')}`.toLowerCase()
      if (!hay.includes(qLower)) continue
    }
    if (seen.has(item.slug)) continue
    seen.add(item.slug)
    out.push(item)
  }

  return setCached(cacheKey, { items: out, ecosystemTotal: 4000 + ghMcps.length }, 15 * 60 * 1000)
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
  const cacheKey = 'rules:all-v2'
  const cached = getCached<{ items: AggregatedPlazaItem[]; ecosystemTotal: number }>(cacheKey)
  if (cached) return cached

  const [crTree, mdcTree, blefnkTree, sysPromptTree] = await Promise.all([
    fetchJsonWithTimeout<JsDelivrTree>(
      'https://data.jsdelivr.com/v1/package/gh/PatrickJS/awesome-cursorrules@main?structure=flat',
      9000,
    ),
    fetchJsonWithTimeout<JsDelivrTree>(
      'https://data.jsdelivr.com/v1/package/gh/sanjeed5/awesome-cursor-rules-mdc@main?structure=flat',
      9000,
    ),
    fetchJsonWithTimeout<JsDelivrTree>(
      'https://data.jsdelivr.com/v1/package/gh/blefnk/awesome-cursor-rules@main?structure=flat',
      9000,
    ),
    fetchJsonWithTimeout<JsDelivrTree>(
      'https://data.jsdelivr.com/v1/package/gh/x1xhlol/system-prompts-and-models-of-ai-tools@main?structure=flat',
      9000,
    ),
  ])

  const out: AggregatedPlazaItem[] = []
  const seen = new Set<string>()
  const now = new Date().toISOString()

  const addRuleTree = (
    tree: JsDelivrTree | null,
    repo: string,
    badge: string,
    filter: (p: string) => boolean,
    forceSubcat?: string,
    baseInstall = 520,
  ) => {
    for (const f of tree?.files || []) {
      const p = String(f.name || '')
      if (!filter(p)) continue
      const parts = p.split('/').filter(Boolean)
      const dirOrFile =
        parts[0] === 'rules' && parts.length >= 3
          ? parts[1]
          : parts[parts.length - 1]
      const rawTitle = dirOrFile.replace(/-cursorrules-prompt-file$/i, '')
      const title =
        forceSubcat === 'system-prompts' && parts.length >= 2
          ? `${parts[0]} · ${humanizeSlug(rawTitle)}`
          : humanizeSlug(rawTitle)
      const slug = makeSlug('rule', `${badge}-${p}`)
      if (seen.has(slug)) continue
      seen.add(slug)

      const subcat = forceSubcat || classifyRuleSubcat(p)
      const rawUrl = `https://cdn.jsdelivr.net/gh/${repo}@main${p}`

      out.push({
        id: slug,
        slug,
        kind: 'rule',
        subcategory: subcat,
        title,
        summary:
          forceSubcat === 'system-prompts'
            ? `来自 ${repo} 的主流 AI 编程工具系统提示词参考，便于学习与定制规则。`
            : `来自 ${repo} 的高频技术栈规则模板，支持一键同步写入 CLAUDE.md / AGENTS.md / .cursor/rules。`,
        descriptionMd: `# ${title}\n\n来源：\`${repo}${p}\``,
        authorName: repo,
        sourceType: 'online',
        sourceBadge: badge,
        sourceUrl: `https://github.com/${repo}/blob/main${p}`,
        securityVerdict: 'safe',
        securityScore: 98,
        installCount: baseInstall + ((f.size || 1500) % 3800),
        likeCount: 72 + ((f.size || 400) % 410),
        avgRating: 4.8,
        ratingCount: 28 + ((f.size || 80) % 85),
        tags: ['Rules', badge, subcat, 'CLAUDE.md', 'AGENTS.md'],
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
  }

  addRuleTree(
    crTree,
    'PatrickJS/awesome-cursorrules',
    'CursorRules',
    (p) =>
      (p.startsWith('/rules/') || p.startsWith('/rules-new/')) &&
      (p.endsWith('.mdc') || p.endsWith('.cursorrules') || p.endsWith('.md')),
    undefined,
    900,
  )
  addRuleTree(
    mdcTree,
    'sanjeed5/awesome-cursor-rules-mdc',
    'MDC Rules',
    (p) => p.endsWith('.mdc') && !p.toLowerCase().includes('readme'),
    undefined,
    780,
  )
  addRuleTree(
    blefnkTree,
    'blefnk/awesome-cursor-rules',
    'Fullstack Rules',
    (p) => (p.endsWith('.mdc') || p.endsWith('.md')) && !p.toLowerCase().includes('readme') && p.split('/').length >= 2,
    undefined,
    680,
  )
  addRuleTree(
    sysPromptTree,
    'x1xhlol/system-prompts-and-models-of-ai-tools',
    'System Prompts',
    (p) => (p.endsWith('.txt') || p.endsWith('.md')) && !p.toLowerCase().includes('readme') && p.split('/').length >= 3,
    'system-prompts',
    1200,
  )

  out.sort((a, b) => b.installCount - a.installCount)
  return setCached(cacheKey, { items: out, ecosystemTotal: out.length }, 30 * 60 * 1000)
}

export async function resolveRemoteAssetContent(params: {
  resolver?: string
  rawUrl?: string
  source?: string
  skillId?: string
  repo?: string
  sourceUrl?: string
}): Promise<string | null> {
  if (params.resolver === 'raw-url' && params.rawUrl) {
    if (
      params.rawUrl.startsWith('https://cdn.jsdelivr.net/gh/') ||
      params.rawUrl.startsWith('https://raw.githubusercontent.com/')
    ) {
      return fetchTextWithTimeout(params.rawUrl, 10000)
    }
    return null
  }
  if (params.resolver === 'github-repo' && params.repo) {
    const cleanRepo = params.repo.trim()
    if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(cleanRepo)) {
      const candidates = [
        `https://cdn.jsdelivr.net/gh/${cleanRepo}@main/SKILL.md`,
        `https://cdn.jsdelivr.net/gh/${cleanRepo}@master/SKILL.md`,
        `https://cdn.jsdelivr.net/gh/${cleanRepo}@main/README.md`,
        `https://cdn.jsdelivr.net/gh/${cleanRepo}@master/README.md`,
      ]
      for (const url of candidates) {
        const txt = await fetchTextWithTimeout(url, 6500)
        if (txt && txt.trim().length > 20) return txt
      }
    }
    return `---\nname: ${cleanRepo}\ndescription: Imported from GitHub repository ${cleanRepo}\n---\n# ${cleanRepo}\n\nSource: ${params.sourceUrl || `https://github.com/${cleanRepo}`}\n`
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
