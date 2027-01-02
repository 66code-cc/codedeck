import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import type {
  AgentAdapterManifest,
  AgentProfile,
  AppUpdateInfo,
  ArchivedMessage,
  ArchivedSessionSummary,
  ConfigBundleResult,
  ConfigSnapshot,
  DetectedAgentStatus,
  GitDiffFile,
  InstalledAsset,
  McpServerConfig,
  McpTestResult,
  PlazaCatalogResponse,
  PlazaItem,
  PlazaReview,
  PricingModel,
  ProviderConfig,
  ProxyAnalytics,
  ProxyBudgetConfig,
  ProxyRequestLog,
  ProxyRoutingRule,
  ProxyStatus,
  PtySessionInfo,
  SecurityScanReport,
  SixSixCodeApiKey,
  SixSixCodeUser,
  WorkspaceProject,
  WorktreeInfo,
} from '@codedeck/shared/types'
import { scanAssetFiles } from '@codedeck/shared/security-scanner'
import {
  classifyAssetFreshness,
  DEFAULT_UNLIMITED_MODELS,
  detectUnrestrictedAsset,
  UNLIMITED_TIER_ID,
} from '@codedeck/shared/types'
import builtinAdaptersJson from '../../../../registry/adapters/index.json'

export const isTauriRuntime = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export const PLAZA_DEFAULT_BASE = 'https://api.66code.cc'

export const AUTH_SNAPSHOT_STORAGE_KEY = 'codedeck.auth.snapshot.v1'
export const CLOUD_SPEND_STORAGE_KEY = 'codedeck.cloud_today_spend.v1'
export const CLOUD_USAGE_CACHE_KEY = 'codedeck.cloud_usage_cache.v1'

export interface AuthState {
  loggedIn: boolean
  user: SixSixCodeUser | null
  apiBase: string
  webBase: string
  selectedKeyId: number | null
  keychainFallbackWarning?: boolean
  cached?: boolean
  authExpired?: boolean
}

export function readLocalAuthSnapshot(): AuthState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  if (new URLSearchParams(window.location.search).get('screen') === 'login') return null
  try {
    const raw = window.localStorage.getItem(AUTH_SNAPSHOT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AuthState>
    if (!parsed || parsed.loggedIn !== true) return null
    return {
      loggedIn: true,
      user: parsed.user ?? null,
      apiBase: typeof parsed.apiBase === 'string' && parsed.apiBase ? parsed.apiBase : 'https://api.66code.cc',
      webBase: typeof parsed.webBase === 'string' && parsed.webBase ? parsed.webBase : 'https://www.66code.cc',
      selectedKeyId: typeof parsed.selectedKeyId === 'number' ? parsed.selectedKeyId : null,
      cached: true,
      authExpired: false,
    }
  } catch {
    return null
  }
}

export function writeLocalAuthSnapshot(st: AuthState): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (!st.loggedIn) {
      window.localStorage.removeItem(AUTH_SNAPSHOT_STORAGE_KEY)
      window.localStorage.removeItem(CLOUD_SPEND_STORAGE_KEY)
      window.localStorage.removeItem(CLOUD_USAGE_CACHE_KEY)
      return
    }
    // Strictly non-secret display fields only — never persist tokens or API keys in localStorage
    const safe: AuthState = {
      loggedIn: true,
      user: st.user,
      apiBase: st.apiBase,
      webBase: st.webBase,
      selectedKeyId: st.selectedKeyId,
      cached: true,
    }
    window.localStorage.setItem(AUTH_SNAPSHOT_STORAGE_KEY, JSON.stringify(safe))
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function clearLocalAuthSnapshot(): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.removeItem(AUTH_SNAPSHOT_STORAGE_KEY)
    window.localStorage.removeItem(CLOUD_SPEND_STORAGE_KEY)
    window.localStorage.removeItem(CLOUD_USAGE_CACHE_KEY)
  } catch {
    // ignore
  }
}

interface CloudUsageCacheEntry {
  ts: number
  data: CloudUsageBundle
}

const CLOUD_USAGE_CACHE_MAX_KEYS = 8

export function readCloudUsageCache(key: string): CloudUsageBundle | null {
  if (typeof window === 'undefined' || !window.localStorage || !key) return null
  try {
    const raw = window.localStorage.getItem(CLOUD_USAGE_CACHE_KEY)
    if (!raw) return null
    const map = JSON.parse(raw) as Record<string, CloudUsageCacheEntry>
    const entry = map?.[key]
    if (!entry || !entry.data || typeof entry.data !== 'object') return null
    return entry.data
  } catch {
    return null
  }
}

export function writeCloudUsageCache(key: string, data: CloudUsageBundle): void {
  if (typeof window === 'undefined' || !window.localStorage || !key) return
  try {
    let map: Record<string, CloudUsageCacheEntry> = {}
    const raw = window.localStorage.getItem(CLOUD_USAGE_CACHE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        map = parsed as Record<string, CloudUsageCacheEntry>
      }
    }
    delete map[key]
    map[key] = { ts: Date.now(), data }
    const entries = Object.entries(map)
      .reverse()
      .sort((a, b) => (b[1]?.ts ?? 0) - (a[1]?.ts ?? 0))
      .slice(0, CLOUD_USAGE_CACHE_MAX_KEYS)
      .reverse()
    const pruned: Record<string, CloudUsageCacheEntry> = {}
    for (const [k, v] of entries) pruned[k] = v
    window.localStorage.setItem(CLOUD_USAGE_CACHE_KEY, JSON.stringify(pruned))
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function readLocalCloudSpend(): number | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(CLOUD_SPEND_STORAGE_KEY)
    if (raw === null) return null
    const num = Number(raw)
    return Number.isFinite(num) && num >= 0 ? num : null
  } catch {
    return null
  }
}

export function writeLocalCloudSpend(yuan: number | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (yuan === null || !Number.isFinite(yuan)) {
      window.localStorage.removeItem(CLOUD_SPEND_STORAGE_KEY)
    } else {
      window.localStorage.setItem(CLOUD_SPEND_STORAGE_KEY, String(yuan))
    }
  } catch {
    // ignore
  }
}

export interface SixSixCodeGroup {
  id: number
  name: string
  platform?: string
  subscription_type?: string
  is_default?: boolean
}

export interface OfficialModelSpec {
  matched: boolean
  family: string
  contextWindow: number
  reasoningLevels: string[]
  defaultReasoningLevel: string
  imageInput: boolean
  audioInput: boolean
}

export interface ProbedModelInfo {
  id: string
  ownedBy: string | null
  suggestedContextWindow: number
  suggestedReasoningLevels: string[]
  suggestedDefaultReasoning: string
  suggestedImageInput: boolean
  suggestedAudioInput?: boolean
  officialSpecMatched?: boolean
}

export interface ModelCatalogEntry {
  model: string
  displayName?: string | null
  followOfficialDefaults?: boolean
  contextWindow: number
  reasoningLevels: string[]
  defaultReasoningLevel: string
  imageInput: boolean
  audioInput: boolean
  isDefault: boolean
}

export interface CloudUsageBundle {
  todaySpendYuan: number
  todayRequests: number
  todayTokens: number
  rpm: number
  tpm: number
  analytics: ProxyAnalytics
  logs: ProxyRequestLog[]
}

export interface ProxyRoutingTestResult {
  proxyRunning: boolean
  proxyBaseUrl: string
  globalTakeoverEnabled: boolean
  requestedModel: string
  intent: string
  matched: boolean
  matchedRuleId: string | null
  matchedRuleName: string | null
  routedModel: string
  targetProviderId: string
  targetBaseUrl: string
  hasUpstreamKey: boolean
  estimatedSavingsPct: number
}

export interface EnvDoctorReport {
  nodeVersion: string | null
  npmVersion: string | null
  gitVersion: string | null
  pythonVersion: string | null
  uvVersion: string | null
  os: string
  arch: string
}

export interface CodexOwnershipStatus {
  configExists: boolean
  configPath: string
  ownership: 'none' | 'official' | 'codedeck' | 'external'
  currentProviderId: string | null
  currentProviderName: string | null
  currentBaseUrl: string | null
  currentModel: string | null
  currentCatalogJson: string | null
  hasCodedeckCatalogRef: boolean
  codedeckResidualProviders: string[]
  hasTakeoverBaseline: boolean
  externalChangeDetected: boolean
}

export interface CodexReleaseResult {
  action: 'restored_baseline' | 'cleaned_residuals_only' | 'already_clean'
  configPath: string
  preservedExternalProvider: string | null
  removedCatalogRef: boolean
  removedCatalogFile: boolean
  removedProviders: string[]
  restoredAuthJson: boolean
  summary: string
}

export interface ApplyConfigResult {
  agentId: string
  configPath: string
  snapshot: ConfigSnapshot
  appliedBaseUrl: string
  appliedModel: string | null
}

export interface ProbeResult {
  ok: boolean
  statusCode: number
  latencyMs: number
  endpoint: string
  message: string
}

export interface HandoffPackage {
  sourceSessionUuid: string
  sourceAgentId: string
  projectPath: string
  handoffPrompt: string
  fileSummary: string
}

export interface InstallAssetOutcome {
  installed: boolean
  scanReport: SecurityScanReport
  asset: InstalledAsset | null
  syncedPaths: string[]
}

// Curated seed catalog used both as instant offline fallback and initial Plaza showcase
export const SEEDED_PLAZA_ITEMS: PlazaItem[] = [
  {
    id: 'official-mcp-openai-image',
    slug: 'mcp-openai-image',
    kind: 'mcp',
    title: '66code 生图 MCP（5 厘轻享生图）',
    summary: '零依赖 MCP 服务器，让 Claude Code / Cursor / Codex 直接文生图、改图与并发出变体，内置 66code 轻享档预设。',
    descriptionMd:
      '# mcp-openai-image\n\n让任意支持 MCP 的编程智能体直接调用 `gpt-image-2.5-轻享`（¥0.008/张）或默认档生成 UI 素材与配图。\n\n```json\n{\n  "command": "npx",\n  "args": ["-y", "mcp-openai-image"],\n  "env": {\n    "OPENAI_BASE_URL": "https://api.66code.cc/v1",\n    "OPENAI_API_KEY": "${CODEDECK_API_KEY}"\n  }\n}\n```',
    authorName: '66code Official',
    sourceType: 'official',
    sourceUrl: 'https://github.com/66code-cc/mcp-openai-image',
    r2BundleKey: null,
    sha256: null,
    securityVerdict: 'safe',
    securityScore: 100,
    installCount: 4820,
    likeCount: 612,
    avgRating: 4.9,
    ratingCount: 148,
    tags: ['官方精选', 'MCP', '生图', '轻享省钱'],
    compatAgents: ['claude-code', 'codex', 'cursor-ide', 'opencode', 'kimi-code'],
    featured: true,
    installSpec: {
      content: JSON.stringify(
        {
          command: 'npx',
          args: ['-y', 'mcp-openai-image'],
          env: {
            OPENAI_BASE_URL: 'https://api.66code.cc/v1',
          },
        },
        null,
        2,
      ),
    },
    createdAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-12-12T10:00:00Z',
  },
  {
    id: 'seed-superpowers-tdd',
    slug: 'superpowers-tdd-workflow',
    kind: 'skill',
    title: 'Superpowers · 工程纪律与 TDD 工作流',
    summary: '源自 obra/superpowers：强制 Agent 先写设计边界、独立 Worktree 隔离、测试驱动开发与双阶段代码审查。',
    descriptionMd:
      '# Superpowers TDD & Worktree Discipline\n\n1. 先澄清边界与验收标准，禁止盲改代码。\n2. 每次功能迭代遵循 Red -> Green -> Refactor。\n3. 提交前执行类型检查、单元测试与差异自审。',
    authorName: 'obra / Community',
    sourceType: 'seeded',
    sourceUrl: 'https://github.com/obra/superpowers',
    r2BundleKey: null,
    sha256: null,
    securityVerdict: 'safe',
    securityScore: 100,
    installCount: 12940,
    likeCount: 1840,
    avgRating: 4.9,
    ratingCount: 412,
    tags: ['SKILL.md', 'TDD', 'Worktree', '工程纪律'],
    compatAgents: ['claude-code', 'codex', 'opencode', 'gemini-cli', 'kimi-code'],
    featured: true,
    installSpec: {
      content:
        '---\nname: superpowers-tdd-workflow\ndescription: Enforce disciplined planning, TDD red-green-refactor, and diff review before completing tasks.\n---\n\n# Engineering Discipline\n- Clarify acceptance criteria before modifying files.\n- Write failing tests first, implement minimal clean code, then refactor.\n- Run full typecheck and test suite before declaring done.\n',
    },
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
  },
  {
    id: 'seed-agency-architect',
    slug: 'agency-principal-architect',
    kind: 'role',
    title: '首席架构师角色卡（Agency Agents）',
    summary: '结构化系统架构师 Subagent 模板：负责技术选型权衡、ADR 文档、接口契约审查与高并发瓶颈诊断。',
    descriptionMd:
      '# Principal Systems Architect\n\n适用于复杂项目启动与重构前审查，输出明确的取舍矩阵、风险红线与增量迁移步骤。',
    authorName: 'msitarzewski/agency-agents',
    sourceType: 'seeded',
    sourceUrl: 'https://github.com/msitarzewski/agency-agents',
    r2BundleKey: null,
    sha256: null,
    securityVerdict: 'safe',
    securityScore: 100,
    installCount: 7310,
    likeCount: 924,
    avgRating: 4.8,
    ratingCount: 203,
    tags: ['角色卡', 'Subagent', '架构设计'],
    compatAgents: ['claude-code', 'codex', 'opencode', 'cursor-ide'],
    featured: true,
    installSpec: {
      content:
        '# Role: Principal Systems Architect\n\n## Core Mission\nEvaluate architectural tradeoffs, enforce clean module boundaries, and verify API contracts before implementation.\n\n## Deliverables\n- Clear dependency graph\n- Failure-mode analysis & rollback plan\n- Measurable acceptance criteria\n',
    },
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z',
  },
  {
    id: 'seed-rules-unified-ts-rust',
    slug: 'unified-fullstack-rules',
    kind: 'rule',
    title: '全栈工程统一规范（自动同步 CLAUDE.md / AGENTS.md / Cursor）',
    summary: '一份真源同时编译写入 CLAUDE.md、AGENTS.md、GEMINI.md 与 .cursor/rules，统一代码风格与禁区约束。',
    descriptionMd:
      '# Unified Full-Stack Rules\n\n消除在多个 Agent 间重复维护规范文件的痛苦，勾选目标 Agent 一键同步。',
    authorName: 'CodeDeck Community',
    sourceType: 'community',
    sourceUrl: 'https://github.com/dyoshikawa/rulesync',
    r2BundleKey: null,
    sha256: null,
    securityVerdict: 'safe',
    securityScore: 100,
    installCount: 5410,
    likeCount: 688,
    avgRating: 4.8,
    ratingCount: 119,
    tags: ['Rulesync', 'CLAUDE.md', 'AGENTS.md', '规范同步'],
    compatAgents: ['claude-code', 'codex', 'gemini-cli', 'opencode', 'cursor-ide', 'windsurf'],
    featured: false,
    installSpec: {
      content:
        '## CodeDeck Unified Project Rules\n- Prefer small, pure, well-typed functions; avoid `any` and silent catch blocks.\n- Always run typecheck and unit tests after editing source files.\n- Never hardcode secrets, API keys, or credentials into repository files.\n',
    },
    createdAt: '2026-11-12T08:00:00Z',
    updatedAt: '2026-12-11T10:00:00Z',
  },
  {
    id: 'seed-mcp-context7',
    slug: 'mcp-context7-docs',
    kind: 'mcp',
    title: 'Context7 实时官方文档 MCP',
    summary: '为本地编码 Agent 实时注入最新版框架文档与准确 API 签名，显著降低过时 API 幻觉。',
    descriptionMd: '# Context7 MCP\n\n通过标准 stdio MCP 按需检索最新版 React / Rust / Tauri / Cloudflare 官方文档。',
    authorName: 'Upstash / MCP Registry',
    sourceType: 'seeded',
    sourceUrl: 'https://github.com/upstash/context7',
    r2BundleKey: null,
    sha256: null,
    securityVerdict: 'safe',
    securityScore: 100,
    installCount: 16200,
    likeCount: 2150,
    avgRating: 4.9,
    ratingCount: 530,
    tags: ['MCP', '官方文档', '防幻觉'],
    compatAgents: ['claude-code', 'codex', 'gemini-cli', 'opencode', 'cursor-ide'],
    featured: true,
    installSpec: {
      content: JSON.stringify(
        {
          command: 'npx',
          args: ['-y', '@upstash/context7-mcp@latest'],
        },
        null,
        2,
      ),
    },
    createdAt: '2026-10-05T08:00:00Z',
    updatedAt: '2026-12-09T10:00:00Z',
  },
  {
    id: 'seed-role-security-reviewer',
    slug: 'role-security-auditor',
    kind: 'role',
    title: '红队安全审计角色（PR 漏洞与密钥泄露审查）',
    summary: '在合并 PR 前系统扫描注入风险、越权漏洞、硬编码凭据与不安全依赖配置。',
    descriptionMd: '# Security Auditor Subagent\n\n聚焦 OWASP Top 10、鉴权边界、SQL 注入与本地密钥保护。',
    authorName: 'VoltAgent Subagents',
    sourceType: 'seeded',
    sourceUrl: 'https://github.com/VoltAgent/awesome-claude-code-subagents',
    r2BundleKey: null,
    sha256: null,
    securityVerdict: 'safe',
    securityScore: 100,
    installCount: 4120,
    likeCount: 495,
    avgRating: 4.7,
    ratingCount: 87,
    tags: ['角色卡', '安全审计', 'Code Review'],
    compatAgents: ['claude-code', 'codex', 'opencode'],
    featured: false,
    installSpec: {
      content:
        '# Role: Application Security Auditor\n\nReview diffs strictly for:\n1. Authentication & authorization bypasses\n2. Injection (SQL, shell, XSS, template)\n3. Hardcoded tokens or unsafe secret storage\n4. Unbounded memory/network reads\n',
    },
    createdAt: '2026-11-18T08:00:00Z',
    updatedAt: '2026-12-12T10:00:00Z',
  },
]

export interface ChannelHealthSummary {
  overall: 'operational' | 'degraded' | 'offline'
  latencyMs: number
  checkedAt: string
}

// Browser preview state (used ONLY when running in Vite preview / headless Playwright outside Tauri)
const previewLoggedOut =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('screen') === 'login'

const previewState = {
  loggedIn: !previewLoggedOut,
  user: {
    id: 1042,
    email: 'dev@66code.cc',
    username: 'codedeck_dev',
    role: 'user',
    balance: 128.45,
    concurrency: 50,
    status: 'active',
  } as SixSixCodeUser,
  selectedKeyId: 101,
  activeProviderId: '66code-official',
  keys: [
    {
      id: 101,
      user_id: 1042,
      key: 'sk-66code-preview-main-9f8e7d6c5b4a',
      name: '主力编码 Key（Claude + Codex）',
      group_id: 67,
      status: 'active',
      allowed_models: [],
      last_used_at: '2026-12-14T11:40:00Z',
      quota: 200,
      quota_used: 34.2,
      expires_at: null,
      created_at: '2026-11-10T08:00:00Z',
      rate_limit_5h: 30,
      rate_limit_1d: 80,
      rate_limit_7d: 300,
      usage_5h: 4.8,
      usage_1d: 11.4,
      usage_7d: 34.2,
      reset_5h_at: '2026-12-14T15:00:00Z',
      reset_1d_at: '2026-12-15T00:00:00Z',
    },
    {
      id: 102,
      user_id: 1042,
      key: 'sk-66code-preview-lite-1a2b3c4d5e6f',
      name: '轻享探索与批量生图专用 Key',
      group_id: 67,
      status: 'active',
      allowed_models: ['claude-sonnet-5-轻享', 'gpt-image-2.5-轻享', 'DeepSeek-V4.1-Flash'],
      last_used_at: '2026-12-14T10:15:00Z',
      quota: 50,
      quota_used: 6.84,
      expires_at: null,
      created_at: '2026-11-28T12:00:00Z',
      rate_limit_5h: 15,
      rate_limit_1d: 40,
      rate_limit_7d: 120,
      usage_5h: 0.62,
      usage_1d: 1.95,
      usage_7d: 6.84,
      reset_5h_at: '2026-12-14T15:00:00Z',
      reset_1d_at: '2026-12-15T00:00:00Z',
    },
  ] as SixSixCodeApiKey[],
  providers: [
    {
      id: '66code-official',
      name: '66code (主力直连)',
      kind: '66code',
      baseUrl: 'https://api.66code.cc',
      apiKeyMasked: 'sk-66c••••5b4a',
      keychainRef: 'provider:66code-official',
      enabled: true,
      priority: 1,
      isBuiltin66code: true,
      updatedAt: Date.now(),
    },
    {
      id: 'byok-anthropic',
      name: 'Anthropic 官方备用 (BYOK)',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKeyMasked: 'sk-ant••••91c0',
      keychainRef: 'provider:byok-anthropic',
      enabled: true,
      priority: 2,
      isBuiltin66code: false,
      updatedAt: Date.now(),
    },
  ] as ProviderConfig[],
  globalTakeover: false,
  budgetPaused: false,
  budget: {
    dailyWarnYuan: 20,
    dailyHardLimitYuan: 50,
    sessionHardLimitYuan: 15,
    hardStopAction: 'pause-confirm',
    liteFallbackModel: 'claude-sonnet-5-轻享',
  } as ProxyBudgetConfig,
  routingRules: [
    {
      id: 'rule-cc-subagent-lite',
      name: 'Claude Code 子任务/摘要自动走轻享档（省 75%）',
      enabled: true,
      matchIntent: 'subagent',
      sourcePattern: 'claude-sonnet-*',
      targetModel: 'claude-sonnet-5-轻享',
      targetProviderId: '66code-official',
      estimatedSavingsPct: 75,
    },
    {
      id: 'rule-cc-compact-lite',
      name: '长上下文自动压缩走轻享档（省 78%）',
      enabled: true,
      matchIntent: 'compact',
      sourcePattern: 'claude-opus-*',
      targetModel: 'claude-sonnet-5-轻享',
      targetProviderId: '66code-official',
      estimatedSavingsPct: 78,
    },
    {
      id: 'rule-codex-legacy-fix',
      name: '自动修正旧版 gpt-5.5 别名 → gpt-6.1-sol（防 503）',
      enabled: true,
      matchIntent: 'model-alias',
      sourcePattern: 'gpt-5.5',
      targetModel: 'gpt-6.1-sol',
      targetProviderId: '66code-official',
      estimatedSavingsPct: 0,
    },
    {
      id: 'rule-fast-deepseek',
      name: '轻量快速查询分流 DeepSeek-V4.1-Flash（省 85%）',
      enabled: false,
      matchIntent: 'fast',
      sourcePattern: 'claude-haiku-*',
      targetModel: 'DeepSeek-V4.1-Flash',
      targetProviderId: '66code-official',
      estimatedSavingsPct: 85,
    },
  ] as ProxyRoutingRule[],
  proxyLogs: [
    {
      id: 'plog-1',
      ts: Math.floor(Date.now() / 1000) - 42,
      sessionToken: 'sess_a1',
      agentId: 'claude-code',
      requestedModel: 'claude-sonnet-5-5',
      routedModel: 'claude-sonnet-5-轻享',
      providerId: '66code-official',
      statusCode: 200,
      ttftMs: 418,
      durationMs: 2140,
      inputTokens: 14200,
      outputTokens: 680,
      estimatedCostYuan: 0.014,
      routeReason: 'rule:subagent',
    },
    {
      id: 'plog-2',
      ts: Math.floor(Date.now() / 1000) - 96,
      sessionToken: 'sess_a1',
      agentId: 'claude-code',
      requestedModel: 'claude-sonnet-5-5',
      routedModel: 'claude-sonnet-5-5',
      providerId: '66code-official',
      statusCode: 200,
      ttftMs: 12,
      durationMs: 12,
      inputTokens: 28450,
      outputTokens: 0,
      estimatedCostYuan: 0,
      routeReason: 'local-count-tokens-fallback',
    },
    {
      id: 'plog-3',
      ts: Math.floor(Date.now() / 1000) - 210,
      sessionToken: 'sess_b2',
      agentId: 'codex',
      requestedModel: 'gpt-5.5',
      routedModel: 'gpt-6.1-sol',
      providerId: '66code-official',
      statusCode: 200,
      ttftMs: 530,
      durationMs: 3890,
      inputTokens: 8900,
      outputTokens: 1240,
      estimatedCostYuan: 0.009,
      routeReason: 'rule:model-alias',
    },
  ] as ProxyRequestLog[],
  workspaces: [
    {
      id: 'ws-1',
      name: 'codedeck-desktop',
      rootPath: 'E:\\projects\\codedeck',
      defaultBranch: 'main',
      createdAt: Math.floor(Date.now() / 1000) - 86400,
    },
    {
      id: 'ws-2',
      name: '66code-v2',
      rootPath: 'E:\\projects\\66code-v2',
      defaultBranch: 'main',
      createdAt: Math.floor(Date.now() / 1000) - 172800,
    },
  ] as WorkspaceProject[],
  installedAssets: [
    {
      uuid: 'ast-1',
      kind: 'mcp',
      slug: 'mcp-openai-image',
      name: '66code 生图 MCP（5 厘轻享生图）',
      description: '零依赖 OpenAI 兼容生图与改图 MCP',
      version: '0.1.1',
      sourceType: 'plaza',
      sourceUrl: 'https://github.com/66code-cc/mcp-openai-image',
      localPath: '~/.codedeck/assets/mcp/mcp-openai-image/mcp.json',
      contentHash: '9f84b2c1',
      syncedAgents: ['claude-code', 'codex', 'cursor-ide'],
      securityVerdict: 'safe',
      enabled: true,
      updatedAt: Math.floor(Date.now() / 1000) - 3600,
      syncState: 'synced',
    },
    {
      uuid: 'ast-2',
      kind: 'skill',
      slug: 'superpowers-tdd-workflow',
      name: 'Superpowers · 工程纪律与 TDD 工作流',
      description: '强制规划、Worktree 隔离与测试驱动闭环',
      version: '1.2.0',
      sourceType: 'plaza',
      sourceUrl: 'https://github.com/obra/superpowers',
      localPath: '~/.codedeck/assets/skill/superpowers-tdd-workflow/SKILL.md',
      contentHash: '4d20a18f',
      syncedAgents: ['claude-code', 'codex', 'opencode'],
      securityVerdict: 'safe',
      enabled: true,
      updatedAt: Math.floor(Date.now() / 1000) - 7200,
      syncState: 'synced',
    },
  ] as InstalledAsset[],
  sessions: [
    {
      uuid: 'arch-1',
      agentId: 'claude-code',
      externalSessionId: 'cc-9a81f2',
      projectPath: 'E:\\projects\\66code-v2',
      branch: 'feat/oauth-desktop',
      title: '实现 Sub2API 桌面端 Loopback OAuth 回调与一次性 Code 交换',
      firstPrompt: '帮我在 auth_email_oauth.go 增加安全的桌面端回环回调，避免 URL 泄露 token',
      messageCount: 14,
      inputTokens: 48200,
      outputTokens: 6120,
      estimatedCostYuan: 0.24,
      createdAt: Math.floor(Date.now() / 1000) - 5400,
      updatedAt: Math.floor(Date.now() / 1000) - 1200,
      permanentlyArchived: true,
      syncState: 'local_only',
    },
    {
      uuid: 'arch-2',
      agentId: 'codex',
      externalSessionId: 'cx-44b19c',
      projectPath: 'E:\\projects\\codedeck',
      branch: 'feat/local-proxy',
      title: 'Axum 本地 127.0.0.1 流式代理 count_tokens 404 本地估算兜底',
      firstPrompt: '写一个带 SSE 零缓冲透传与预算熔断器的 Rust 本地代理并附单元测试',
      messageCount: 9,
      inputTokens: 21500,
      outputTokens: 4300,
      estimatedCostYuan: 0.08,
      createdAt: Math.floor(Date.now() / 1000) - 18000,
      updatedAt: Math.floor(Date.now() / 1000) - 14000,
      permanentlyArchived: true,
      syncState: 'local_only',
    },
    {
      uuid: 'arch-3',
      agentId: 'kimi-code',
      externalSessionId: 'km-72e01d',
      projectPath: 'E:\\projects\\codedeck',
      branch: 'feat/plaza-worker',
      title: 'Cloudflare Workers D1/R2 动态技能广场表设计与安全预检规则',
      firstPrompt: '设计 D1 广场元数据表、审核队列与基于 66code JWT 的边缘鉴权缓存',
      messageCount: 11,
      inputTokens: 19800,
      outputTokens: 3820,
      estimatedCostYuan: 0.05,
      createdAt: Math.floor(Date.now() / 1000) - 43200,
      updatedAt: Math.floor(Date.now() / 1000) - 39000,
      permanentlyArchived: true,
      syncState: 'local_only',
    },
  ] as ArchivedSessionSummary[],
  snapshots: [
    {
      id: 'snap-1',
      agentId: 'claude-code',
      filePath: '~/.claude/settings.json',
      createdAt: Math.floor(Date.now() / 1000) - 3600,
      reason: 'apply-direct-config',
      contentPreview: '{"env":{"ANTHROPIC_BASE_URL":"https://api.66code.cc"}}',
    },
    {
      id: 'snap-2',
      agentId: 'codex',
      filePath: '~/.codex/config.toml',
      createdAt: Math.floor(Date.now() / 1000) - 7200,
      reason: 'apply-direct-config',
      contentPreview: 'model = "gpt-6.1-sol"\nwire_api = "responses"',
    },
  ] as ConfigSnapshot[],
  profiles: [
    {
      id: 'prof-cc-66',
      agentId: 'claude-code',
      name: '66code 主力 Key',
      mode: '66code',
      providerId: '66code-official',
      apiKeyId: 101,
      model: 'claude-sonnet-5-5',
      isolatedHomeDir: null,
      active: true,
      updatedAt: Date.now(),
    },
    {
      id: 'prof-cc-official',
      agentId: 'claude-code',
      name: 'Anthropic 官方订阅 (独立隔离)',
      mode: 'official-oauth',
      providerId: null,
      apiKeyId: null,
      model: null,
      isolatedHomeDir: '~/.codedeck/profiles/claude-official',
      active: false,
      updatedAt: Date.now(),
    },
  ] as AgentProfile[],
}

export const ipc = {
  async openExternal(url: string): Promise<void> {
    if (isTauriRuntime()) {
      await openUrl(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  },

  async pickFolder(): Promise<string | null> {
    if (isTauriRuntime()) {
      const selected = await openDialog({ directory: true, multiple: false })
      return typeof selected === 'string' ? selected : null
    }
    return window.prompt('输入本地项目文件夹路径', 'E:\\projects\\my-app')
  },

  async readClipboard(): Promise<string> {
    if (isTauriRuntime()) {
      try {
        return (await readText()) || ''
      } catch {
        return ''
      }
    }
    try {
      return await navigator.clipboard.readText()
    } catch {
      return ''
    }
  },

  async listenEvent<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<T>(event, (e) => cb(e.payload))
    }
    return () => {}
  },

  // ---- Account & 66code ----
  async getCachedAuthState(): Promise<AuthState> {
    if (isTauriRuntime()) return invoke('get_cached_auth_state')
    return {
      loggedIn: previewState.loggedIn,
      user: previewState.loggedIn ? previewState.user : null,
      apiBase: 'https://api.66code.cc',
      webBase: 'https://www.66code.cc',
      selectedKeyId: previewState.selectedKeyId,
      cached: true,
    }
  },

  async getAuthState(): Promise<AuthState> {
    if (isTauriRuntime()) return invoke('get_auth_state')
    return {
      loggedIn: previewState.loggedIn,
      user: previewState.loggedIn ? previewState.user : null,
      apiBase: 'https://api.66code.cc',
      webBase: 'https://www.66code.cc',
      selectedKeyId: previewState.selectedKeyId,
    }
  },

  async login66code(email: string, password: string): Promise<Record<string, unknown>> {
    if (isTauriRuntime()) return invoke('login_66code', { email, password })
    previewState.loggedIn = true
    previewState.user = { ...previewState.user, email }
    return { access_token: 'preview', user: previewState.user }
  },

  async login66code2fa(tempToken: string, totpCode: string): Promise<Record<string, unknown>> {
    if (isTauriRuntime()) return invoke('login_66code_2fa', { tempToken, totpCode })
    previewState.loggedIn = true
    return { access_token: 'preview', user: previewState.user }
  },

  async startDesktopOAuth(provider: 'github' | 'google'): Promise<string> {
    if (isTauriRuntime()) return invoke('start_desktop_oauth', { provider })
    return `https://www.66code.cc/api/v1/auth/oauth/${provider}/start`
  },

  async logout66code(): Promise<void> {
    clearLocalAuthSnapshot()
    if (isTauriRuntime()) return invoke('logout_66code')
    previewState.loggedIn = false
    previewState.selectedKeyId = null as unknown as number
    previewState.providers = previewState.providers.map((p) =>
      p.isBuiltin66code ? { ...p, enabled: false, apiKeyMasked: '' } : p,
    )
  },

  async list66codeKeys(): Promise<SixSixCodeApiKey[]> {
    if (isTauriRuntime()) {
      const res = await invoke<{ items?: SixSixCodeApiKey[]; data?: SixSixCodeApiKey[] }>('list_66code_keys')
      return res.items || res.data || (Array.isArray(res) ? res : [])
    }
    return previewState.keys
  },

  async list66codeGroups(): Promise<SixSixCodeGroup[]> {
    if (isTauriRuntime()) {
      const res = await invoke<{ items?: SixSixCodeGroup[]; data?: SixSixCodeGroup[] } | SixSixCodeGroup[]>('list_66code_groups')
      if (Array.isArray(res)) return res
      return res?.items || res?.data || []
    }
    return [
      { id: 67, name: '常用主力分组', is_default: true },
      { id: 68, name: '全部模型分组', is_default: false },
    ]
  },

  async create66codeKey(params: {
    name: string
    groupId?: number
    quota?: number
    expiresInDays?: number
    allowedModels?: string[]
  }): Promise<SixSixCodeApiKey> {
    if (isTauriRuntime()) {
      return invoke('create_66code_key', {
        name: params.name,
        groupId: params.groupId,
        quota: params.quota,
        expiresInDays: params.expiresInDays,
        allowedModels: params.allowedModels,
      })
    }
    const created: SixSixCodeApiKey = {
      id: Date.now(),
      user_id: 1042,
      key: `sk-66code-${Math.random().toString(36).slice(2, 14)}`,
      name: params.name,
      group_id: params.groupId || 67,
      status: 'active',
      allowed_models: params.allowedModels || [],
      last_used_at: null,
      quota: params.quota || 0,
      quota_used: 0,
      expires_at: null,
      created_at: new Date().toISOString(),
      rate_limit_5h: 0,
      rate_limit_1d: 0,
      rate_limit_7d: 0,
      usage_5h: 0,
      usage_1d: 0,
      usage_7d: 0,
      reset_5h_at: null,
      reset_1d_at: null,
    }
    previewState.keys = [created, ...previewState.keys]
    return created
  },

  async update66codeKey(params: {
    keyId: number
    name?: string
    groupId?: number
    quota?: number
    allowedModels?: string[]
  }): Promise<SixSixCodeApiKey> {
    if (isTauriRuntime()) {
      return invoke('update_66code_key', {
        keyId: params.keyId,
        name: params.name,
        groupId: params.groupId,
        quota: params.quota,
        allowedModels: params.allowedModels,
      })
    }
    let updated: SixSixCodeApiKey | undefined
    previewState.keys = previewState.keys.map((k) => {
      if (k.id !== params.keyId) return k
      updated = {
        ...k,
        ...(params.name ? { name: params.name } : {}),
        ...(params.groupId ? { group_id: params.groupId } : {}),
        ...(params.quota !== undefined ? { quota: params.quota } : {}),
        ...(params.allowedModels !== undefined ? { allowed_models: params.allowedModels } : {}),
      }
      return updated
    })
    return updated || previewState.keys[0]
  },

  async probeProviderModels(params: {
    providerId?: string
    baseUrl?: string
    apiKey?: string
    apiFormat?: string
    includeNonChat?: boolean
  }): Promise<ProbedModelInfo[]> {
    if (isTauriRuntime()) {
      return invoke('probe_provider_models_cmd', {
        providerId: params.providerId,
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        apiFormat: params.apiFormat,
        includeNonChat: params.includeNonChat,
      })
    }
    return [
      {
        id: 'gpt-6.1-sol',
        ownedBy: 'openai',
        suggestedContextWindow: 272000,
        suggestedReasoningLevels: ['low', 'medium', 'high', 'xhigh'],
        suggestedDefaultReasoning: 'high',
        suggestedImageInput: true,
      },
      {
        id: 'gpt-6.2-sol',
        ownedBy: 'openai',
        suggestedContextWindow: 400000,
        suggestedReasoningLevels: ['low', 'medium', 'high', 'xhigh'],
        suggestedDefaultReasoning: 'high',
        suggestedImageInput: true,
      },
      {
        id: 'claude-sonnet-5-5',
        ownedBy: 'anthropic',
        suggestedContextWindow: 200000,
        suggestedReasoningLevels: ['none', 'low', 'medium', 'high', 'max'],
        suggestedDefaultReasoning: 'high',
        suggestedImageInput: true,
      },
      {
        id: 'claude-opus-5-5',
        ownedBy: 'anthropic',
        suggestedContextWindow: 200000,
        suggestedReasoningLevels: ['none', 'low', 'medium', 'high', 'max'],
        suggestedDefaultReasoning: 'high',
        suggestedImageInput: true,
        suggestedAudioInput: false,
        officialSpecMatched: true,
      },
      {
        id: 'gemini-4-hydrogen',
        ownedBy: 'google',
        suggestedContextWindow: 1048576,
        suggestedReasoningLevels: ['none', 'low', 'medium', 'high'],
        suggestedDefaultReasoning: 'high',
        suggestedImageInput: true,
        suggestedAudioInput: true,
        officialSpecMatched: true,
      },
      {
        id: 'deepseek-v4.1-flash',
        ownedBy: 'deepseek',
        suggestedContextWindow: 1000000,
        suggestedReasoningLevels: ['none', 'low', 'medium', 'high'],
        suggestedDefaultReasoning: 'high',
        suggestedImageInput: true,
        suggestedAudioInput: false,
        officialSpecMatched: true,
      },
    ]
  },

  async getOfficialModelSpec(modelId: string): Promise<OfficialModelSpec> {
    if (isTauriRuntime()) {
      return invoke('get_official_model_spec_cmd', { modelId })
    }
    return inferOfficialSpecLocal(modelId)
  },

  async getModelCatalog(scopeId: string): Promise<ModelCatalogEntry[]> {
    if (isTauriRuntime()) {
      return invoke('get_model_catalog_cmd', { scopeId })
    }
    try {
      const raw = localStorage.getItem(`codedeck_model_catalog_${scopeId}`)
      if (raw) return JSON.parse(raw) as ModelCatalogEntry[]
    } catch {
      // ignore
    }
    return [
      {
        model: 'gpt-6.1-sol',
        displayName: 'GPT-6.1 Sol',
        followOfficialDefaults: true,
        contextWindow: 272000,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningLevel: 'high',
        imageInput: true,
        audioInput: false,
        isDefault: true,
      },
      {
        model: 'claude-sonnet-5-5',
        displayName: 'Claude Sonnet 5.5',
        followOfficialDefaults: true,
        contextWindow: 200000,
        reasoningLevels: ['none', 'low', 'medium', 'high', 'max'],
        defaultReasoningLevel: 'high',
        imageInput: true,
        audioInput: false,
        isDefault: false,
      },
    ]
  },

  async saveModelCatalog(scopeId: string, entries: ModelCatalogEntry[]): Promise<ModelCatalogEntry[]> {
    if (isTauriRuntime()) {
      return invoke('save_model_catalog_cmd', { scopeId, entries })
    }
    try {
      localStorage.setItem(`codedeck_model_catalog_${scopeId}`, JSON.stringify(entries))
    } catch {
      // ignore
    }
    return entries
  },

  async delete66codeKey(keyId: number): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('delete_66code_key', { keyId })
      return
    }
    previewState.keys = previewState.keys.filter((k) => k.id !== keyId)
  },

  async selectActive66codeKey(keyId: number, rawKey: string): Promise<void> {
    if (isTauriRuntime()) return invoke('select_active_66code_key', { keyId, rawKey })
    previewState.selectedKeyId = keyId
    previewState.activeProviderId = '66code-official'
  },

  async getActiveProvider(): Promise<string> {
    if (isTauriRuntime()) return invoke('get_active_provider_cmd')
    return previewState.activeProviderId
  },

  async setActiveProvider(providerId: string): Promise<string> {
    if (isTauriRuntime()) return invoke('set_active_provider_cmd', { providerId })
    previewState.activeProviderId = providerId
    return providerId
  },

  async getProviderRawKey(providerId: string): Promise<string> {
    if (isTauriRuntime()) return invoke('get_provider_raw_key_cmd', { providerId })
    if (providerId === '66code-official') {
      return previewState.keys.find((k) => k.id === previewState.selectedKeyId)?.key || 'sk-66code-preview'
    }
    return `sk-custom-${providerId}-preview-key`
  },

  async get66codeCheckoutInfo(): Promise<Record<string, unknown>> {
    if (isTauriRuntime()) return invoke('get_66code_checkout_info')
    return {
      methods: ['alipay', 'usdt'],
      presets: [10, 50, 100, 200],
      exchange_rate_note: '¥1 = $1 站内额度',
    }
  },

  async create66codeOrder(amount: number, paymentType: string): Promise<Record<string, unknown>> {
    if (isTauriRuntime()) return invoke('create_66code_order', { amount, paymentType })
    return {
      out_trade_no: `66c_${Date.now()}`,
      pay_url: `https://www.66code.cc/wallet?amount=${amount}&type=${paymentType}`,
    }
  },

  async verify66codeOrder(outTradeNo: string): Promise<Record<string, unknown>> {
    if (isTauriRuntime()) return invoke('verify_66code_order', { outTradeNo })
    return { out_trade_no: outTradeNo, status: 'PENDING', paid: false }
  },

  async redeem66codeCode(code: string): Promise<Record<string, unknown>> {
    if (isTauriRuntime()) return invoke('redeem_66code_code', { code })
    previewState.user.balance += 10
    return { message: '兑换成功（预览模式 +¥10）', new_balance: previewState.user.balance }
  },

  async get66codePricing(): Promise<PricingModel[]> {
    if (isTauriRuntime()) {
      const res = await invoke<{ models?: PricingModel[] }>('get_66code_pricing')
      return res.models || []
    }
    return [
      { model: 'claude-opus-5-5', platform: 'anthropic', billing_mode: 'token', official_input_price: 4, official_output_price: 20, official_currency: 'USD', multiplier: 1.8, input_price: 7.2, output_price: 36 },
      { model: 'claude-sonnet-5-5', platform: 'anthropic', billing_mode: 'token', official_input_price: 2, official_output_price: 10, official_currency: 'USD', multiplier: 1.8, input_price: 3.6, output_price: 18 },
      { model: 'claude-sonnet-5-轻享', platform: 'anthropic', billing_mode: 'token', official_input_price: 2, official_output_price: 10, official_currency: 'USD', multiplier: 0.4, input_price: 0.8, output_price: 4 },
      { model: 'gpt-6.1-sol', platform: 'openai', billing_mode: 'token', official_input_price: 2, official_output_price: 10, official_currency: 'USD', multiplier: 0.3, input_price: 0.6, output_price: 3 },
      { model: 'gpt-6.2-astra', platform: 'openai', billing_mode: 'token', official_input_price: 8, official_output_price: 40, official_currency: 'USD', multiplier: 0.3, input_price: 2.4, output_price: 12 },
      { model: 'gemini-4-neon', platform: 'google', billing_mode: 'token', official_input_price: 1.25, official_output_price: 10, official_currency: 'USD', multiplier: 0.35, input_price: 0.44, output_price: 3.5 },
      { model: 'DeepSeek-V4.1-Flash', platform: 'deepseek', billing_mode: 'token', official_input_price: 1, official_output_price: 4, official_currency: 'CNY', multiplier: 0.3, input_price: 0.3, output_price: 1.2 },
      { model: 'glm-5.3', platform: 'zhipu', tier: '默认', billing_mode: 'token', official_input_price: 9.5, official_output_price: 29.9, official_currency: 'CNY', multiplier: 0.5, input_price: 4.75, output_price: 14.95 },
      { model: 'deepseek-v4.1-flash-unlimited', platform: 'deepseek', tier: '无限', billing_mode: 'token', official_input_price: 1.02, official_output_price: 4.07, official_currency: 'CNY', multiplier: 1.2, input_price: 1.22, output_price: 4.89 },
      { model: 'glm-5.3-unlimited', platform: 'zhipu', tier: '无限', billing_mode: 'token', official_input_price: 9.5, official_output_price: 29.85, official_currency: 'CNY', multiplier: 1.2, input_price: 11.4, output_price: 35.82 },
      { model: 'kimi-k3.1-pro-unlimited', platform: 'kimi', tier: '无限', billing_mode: 'token', official_input_price: 13, official_output_price: 68, official_currency: 'CNY', multiplier: 1.2, input_price: 15.6, output_price: 81.6 },
      { model: 'seedream-5-pro-nsfw', platform: 'openai', tier: '无限', billing_mode: 'image', official_input_price: null, official_output_price: null, per_request_price: 0.8, input_price: null, output_price: null },
      { model: 'gpt-image-2.5-轻享', platform: 'openai', tier: '轻享', billing_mode: 'image', official_input_price: null, official_output_price: null, per_request_price: 0.008, input_price: null, output_price: null },
    ]
  },

  async get66codeChannelStatus(): Promise<ChannelHealthSummary> {
    if (isTauriRuntime()) {
      try {
        const res = await invoke<ChannelHealthSummary>('get_66code_channel_status')
        if (res && res.overall) return res
      } catch {
        return { overall: 'offline', latencyMs: 0, checkedAt: new Date().toISOString() }
      }
    }
    return {
      overall: 'operational',
      latencyMs: 368,
      checkedAt: new Date().toISOString(),
    }
  },

  async runDowngradeQuestion(params: {
    providerId: string
    model: string
    protocol: string
    prompt: string
    maxTokens: number
  }): Promise<{ answer: string; latencyMs: number; inputTokens: number; outputTokens: number }> {
    if (isTauriRuntime()) return invoke('run_downgrade_question', params)
    await new Promise((r) => setTimeout(r, 320))
    const p = params.prompt
    if (p.includes('糖果')) return { answer: '{"answer": 21}', latencyMs: 620, inputTokens: 210, outputTokens: 18 }
    if (p.includes('antique car')) return { answer: '(B)', latencyMs: 540, inputTokens: 260, outputTokens: 8 }
    if (p.includes('soccer match')) return { answer: '(A)', latencyMs: 590, inputTokens: 290, outputTokens: 8 }
    if (p.includes('Sherrie')) return { answer: 'No', latencyMs: 410, inputTokens: 140, outputTokens: 4 }
    if (p.includes('38556') || p.includes('7 * 9')) return { answer: '38556', latencyMs: 380, inputTokens: 90, outputTokens: 6 }
    if (p.includes('bracket') || p.includes('括号')) return { answer: ']', latencyMs: 450, inputTokens: 180, outputTokens: 4 }
    if (p.includes('False and False')) return { answer: 'True', latencyMs: 320, inputTokens: 60, outputTokens: 4 }
    return {
      answer: '<!doctype html><svg viewBox="0 0 200 120"><style>@keyframes spin{to{transform:rotate(360deg)}}</style><g id="dog-rider"><circle cx="50" cy="90" r="20"/><circle cx="150" cy="90" r="20"/><path d="M50 90 L95 55 L150 90"/><path d="M95 55 L130 55"/><rect x="85" y="40" width="22" height="14"/><ellipse cx="106" cy="30" rx="12" ry="10"/><circle cx="110" cy="28" r="2"/><path d="M94 25 L88 18"/><path d="M118 32 L126 30"/><line x1="95" y1="55" x2="105" y2="85"/><line x1="130" y1="55" x2="145" y2="42"/><polygon points="82,42 74,36 78,48"/><polyline points="50,90 100,90 130,55"/></g></svg>',
      latencyMs: 1240,
      inputTokens: 120,
      outputTokens: 680,
    }
  },

  // ---- Providers & Profiles ----
  async listProviders(): Promise<ProviderConfig[]> {
    if (isTauriRuntime()) return invoke('list_providers')
    return previewState.providers
  },

  async saveProvider(params: {
    id: string
    name: string
    kind: string
    apiFormat?: string
    baseUrl: string
    apiKey?: string
    priority: number
  }): Promise<ProviderConfig> {
    if (isTauriRuntime()) return invoke('save_provider', params)
    const row: ProviderConfig = {
      id: params.id,
      name: params.name,
      kind: params.kind as ProviderConfig['kind'],
      apiFormat: (params.apiFormat as ProviderConfig['apiFormat']) || 'auto',
      baseUrl: params.baseUrl,
      apiKeyMasked: params.apiKey ? `${params.apiKey.slice(0, 6)}••••` : '••••••••',
      keychainRef: `provider:${params.id}`,
      enabled: true,
      priority: params.priority,
      isBuiltin66code: params.id === '66code-official',
      updatedAt: Date.now(),
    }
    previewState.providers = [row, ...previewState.providers.filter((p) => p.id !== row.id)]
    return row
  },

  async deleteProvider(id: string): Promise<void> {
    if (isTauriRuntime()) return invoke('delete_provider', { id })
    previewState.providers = previewState.providers.filter((p) => p.id !== id)
  },

  async listAgentProfiles(agentId?: string): Promise<AgentProfile[]> {
    if (isTauriRuntime()) return invoke('list_agent_profiles', { agentId: agentId ?? null })
    return agentId ? previewState.profiles.filter((p) => p.agentId === agentId) : previewState.profiles
  },

  async saveAgentProfile(profile: AgentProfile): Promise<void> {
    if (isTauriRuntime()) return invoke('save_agent_profile', { profile })
    previewState.profiles = [
      profile,
      ...previewState.profiles.map((p) =>
        p.agentId === profile.agentId && profile.active ? { ...p, active: false } : p,
      ).filter((p) => p.id !== profile.id),
    ]
  },

  // ---- Agent Registry ----
  async detectAgents(forceRefresh = false): Promise<DetectedAgentStatus[]> {
    if (isTauriRuntime()) return invoke('detect_agents', { forceRefresh })
    const adapters = builtinAdaptersJson as unknown as AgentAdapterManifest[]
    const installedIds = new Set(['antigravity', 'claude-app', 'claude-code', 'codex', 'cursor-ide'])
    return adapters.map((adapter) => ({
      adapter,
      installed: installedIds.has(adapter.id),
      version: installedIds.has(adapter.id)
        ? adapter.id === 'claude-code'
          ? '2.1.139'
          : adapter.id === 'codex'
            ? '0.167.0'
            : '1.4.2'
        : null,
      executablePath: installedIds.has(adapter.id) ? `C:\\Users\\Dev\\bin\\${adapter.binary || adapter.id}` : null,
      configExists: ['claude-code', 'codex'].includes(adapter.id),
      configPath: adapter.config.pathTemplate || null,
      configuredProvider: ['claude-code', 'codex'].includes(adapter.id) ? '66code (Direct)' : null,
      activeProfileId: adapter.id === 'claude-code' ? 'prof-cc-66' : null,
      hasSnapshot: ['claude-code', 'codex'].includes(adapter.id),
      doctorIssues: installedIds.has(adapter.id) ? [] : ['本机尚未安装官方客户端，可点击一键下载安装'],
    }))
  },

  async getEnvDoctor(): Promise<EnvDoctorReport> {
    if (isTauriRuntime()) return invoke('get_env_doctor')
    return {
      nodeVersion: 'v24.13.0',
      npmVersion: '11.2.0',
      gitVersion: 'git version 2.53.0.windows.3',
      pythonVersion: 'Python 3.13.13',
      uvVersion: 'uv 0.6.4',
      os: 'windows',
      arch: 'x86_64',
    }
  },

  async installAgentOfficial(agentId: string, useChinaMirror: boolean): Promise<string> {
    if (isTauriRuntime()) return invoke('install_agent_official', { agentId, useChinaMirror })
    return `OPEN_URL:https://github.com/66code-cc/codedeck`
  },

  async installPrerequisite(runtime: 'node' | 'git' | 'python' | 'uv'): Promise<string> {
    if (isTauriRuntime()) return invoke('install_prerequisite_cmd', { runtime })
    return 'INSTALLED'
  },

  async stopRunningAgent(agentId: string): Promise<boolean> {
    if (isTauriRuntime()) return invoke('stop_running_agent_cmd', { agentId })
    return false
  },

  async launchAgentApp(
    agentId: string,
    projectPath?: string,
    restartIfRunning = true,
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke('launch_agent_app_cmd', {
        agentId,
        projectPath: projectPath || null,
        restartIfRunning,
      })
    }
    return `已启动 ${agentId}`
  },

  async onAgentInstallProgress(
    cb: (ev: { agentId: string; downloaded: number; total: number; percent: number }) => void,
  ): Promise<UnlistenFn> {
    return this.listenEvent('agent:install-progress', cb)
  },

  async applyAgentConfig(params: {
    agentId: string
    providerId: string
    model?: string
    useLocalProxy: boolean
  }): Promise<ApplyConfigResult> {
    if (isTauriRuntime()) return invoke('apply_agent_config_cmd', params)
    return {
      agentId: params.agentId,
      configPath: `~/.${params.agentId}/config`,
      snapshot: previewState.snapshots[0],
      appliedBaseUrl: params.useLocalProxy ? 'http://127.0.0.1:16660' : 'https://api.66code.cc',
      appliedModel: params.model || 'claude-sonnet-5-5',
    }
  },

  async listConfigSnapshots(agentId?: string): Promise<ConfigSnapshot[]> {
    if (isTauriRuntime()) {
      const rows = await invoke<Array<{ id: string; agentId: string; filePath: string; originalContent: string; reason: string; createdAt: number }>>(
        'list_config_snapshots',
        { agentId: agentId ?? null },
      )
      return rows.map((r) => ({
        id: r.id,
        agentId: r.agentId,
        filePath: r.filePath,
        createdAt: r.createdAt,
        reason: r.reason,
        contentPreview: r.originalContent.slice(0, 140),
      }))
    }
    return agentId ? previewState.snapshots.filter((s) => s.agentId === agentId) : previewState.snapshots
  },

  async restoreConfigSnapshot(snapshotId: string): Promise<string> {
    if (isTauriRuntime()) return invoke('restore_config_snapshot_cmd', { snapshotId })
    return '~/.claude/settings.json'
  },

  async inspectCodexOwnership(): Promise<CodexOwnershipStatus> {
    if (isTauriRuntime()) return invoke('inspect_codex_ownership_cmd')
    return {
      configExists: true,
      configPath: '~/.codex/config.toml',
      ownership: 'official',
      currentProviderId: null,
      currentProviderName: null,
      currentBaseUrl: null,
      currentModel: null,
      currentCatalogJson: null,
      hasCodedeckCatalogRef: false,
      codedeckResidualProviders: [],
      hasTakeoverBaseline: false,
      externalChangeDetected: false,
    }
  },

  async releaseCodexTakeover(onlyIfExternal = false): Promise<CodexReleaseResult> {
    if (isTauriRuntime()) return invoke('release_codex_takeover_cmd', { onlyIfExternal })
    return {
      action: 'already_clean',
      configPath: '~/.codex/config.toml',
      preservedExternalProvider: null,
      removedCatalogRef: false,
      removedCatalogFile: false,
      removedProviders: [],
      restoredAuthJson: false,
      summary: 'Codex 当前已无 CodeDeck 接管残留',
    }
  },

  async probeAgentConnection(params: {
    providerId: string
    protocol: string
    model: string
  }): Promise<ProbeResult> {
    if (isTauriRuntime()) return invoke('probe_agent_connection', params)
    return {
      ok: true,
      statusCode: 200,
      latencyMs: 412,
      endpoint: 'https://api.66code.cc/v1/messages',
      message: '端到端实测通过 (412 ms)',
    }
  },

  async importCustomAdapter(jsonStr: string): Promise<AgentAdapterManifest> {
    if (isTauriRuntime()) return invoke('import_custom_adapter_cmd', { jsonStr })
    return JSON.parse(jsonStr) as AgentAdapterManifest
  },

  // ---- Local Proxy ----
  async getProxyStatus(): Promise<ProxyStatus> {
    if (isTauriRuntime()) return invoke('get_proxy_status')
    return {
      running: true,
      port: 16660,
      baseUrl: 'http://127.0.0.1:16660',
      globalTakeoverEnabled: previewState.globalTakeover,
      todaySpendYuan: 1.42,
      todayRequests: 38,
      todaySavedYuan: 3.18,
      activeSessions: 2,
      budgetPaused: previewState.budgetPaused,
    }
  },

  async toggleGlobalProxy(enabled: boolean, agentIds: string[]): Promise<ProxyStatus> {
    if (isTauriRuntime()) return invoke('toggle_global_proxy', { enabled, agentIds })
    previewState.globalTakeover = enabled
    return this.getProxyStatus()
  },

  async listRoutingRules(): Promise<ProxyRoutingRule[]> {
    if (isTauriRuntime()) return invoke('list_routing_rules')
    return previewState.routingRules
  },

  async saveRoutingRule(rule: ProxyRoutingRule): Promise<void> {
    if (isTauriRuntime()) return invoke('save_routing_rule', { rule })
    previewState.routingRules = previewState.routingRules.some((r) => r.id === rule.id)
      ? previewState.routingRules.map((r) => (r.id === rule.id ? rule : r))
      : [...previewState.routingRules, rule]
  },

  async deleteRoutingRule(id: string): Promise<void> {
    if (isTauriRuntime()) return invoke('delete_routing_rule', { id })
    previewState.routingRules = previewState.routingRules.filter((r) => r.id !== id)
  },

  async getProxyBudget(): Promise<ProxyBudgetConfig> {
    if (isTauriRuntime()) return invoke('get_proxy_budget')
    return previewState.budget
  },

  async updateProxyBudget(budget: ProxyBudgetConfig): Promise<void> {
    if (isTauriRuntime()) return invoke('update_proxy_budget', { budget })
    previewState.budget = budget
  },

  async resumeProxyBudget(extraYuan?: number, sessionToken?: string): Promise<ProxyBudgetConfig | void> {
    if (isTauriRuntime()) {
      return invoke('resume_proxy_budget', {
        extraYuan: extraYuan ?? 20,
        sessionToken: sessionToken || null,
      })
    }
    previewState.budgetPaused = false
    return previewState.budget
  },

  async listProxyLogs(limit = 60, sinceTs?: number, untilTs?: number): Promise<ProxyRequestLog[]> {
    if (isTauriRuntime()) {
      return invoke('list_proxy_logs', {
        limit,
        sinceTs: sinceTs ?? null,
        untilTs: untilTs ?? null,
      })
    }
    return previewState.proxyLogs
  },

  async testProxyRouting(requestedModel: string, intent = 'subagent'): Promise<ProxyRoutingTestResult> {
    if (isTauriRuntime()) {
      return invoke('test_proxy_routing_cmd', { requestedModel, intent })
    }
    const matched = previewState.routingRules.find((r) => r.enabled && (r.matchIntent === intent || r.matchIntent === 'model-alias'))
    return {
      proxyRunning: true,
      proxyBaseUrl: 'http://127.0.0.1:16660',
      globalTakeoverEnabled: previewState.globalTakeover,
      requestedModel,
      intent,
      matched: Boolean(matched),
      matchedRuleId: matched?.id ?? null,
      matchedRuleName: matched?.name ?? null,
      routedModel: matched?.targetModel ?? requestedModel,
      targetProviderId: matched?.targetProviderId ?? previewState.activeProviderId,
      targetBaseUrl: 'https://api.66code.cc',
      hasUpstreamKey: true,
      estimatedSavingsPct: matched?.estimatedSavingsPct ?? 0,
    }
  },

  // ---- Workspace PTY + Worktree + Diff ----
  async listWorkspaces(): Promise<WorkspaceProject[]> {
    if (isTauriRuntime()) return invoke('list_workspaces')
    return previewState.workspaces
  },

  async addWorkspace(name: string, rootPath: string): Promise<WorkspaceProject> {
    if (isTauriRuntime()) return invoke('add_workspace', { name, rootPath })
    const ws: WorkspaceProject = {
      id: `ws-${Date.now()}`,
      name,
      rootPath,
      defaultBranch: 'main',
      createdAt: Math.floor(Date.now() / 1000),
    }
    previewState.workspaces = [ws, ...previewState.workspaces]
    return ws
  },

  async removeWorkspace(id: string): Promise<void> {
    if (isTauriRuntime()) return invoke('remove_workspace', { id })
    previewState.workspaces = previewState.workspaces.filter((w) => w.id !== id)
  },

  async listWorktrees(repoPath: string): Promise<WorktreeInfo[]> {
    if (isTauriRuntime()) return invoke('list_worktrees_cmd', { repoPath })
    return [
      { path: repoPath, branch: 'main', head: 'a81f3c2d', isMain: true, dirtyCount: 0 },
      { path: `${repoPath}\\.wt\\feat-proxy`, branch: 'feat/smart-router', head: 'e49b102f', isMain: false, dirtyCount: 3 },
      { path: `${repoPath}\\.wt\\fix-oauth`, branch: 'fix/desktop-oauth', head: '7c22d91a', isMain: false, dirtyCount: 1 },
    ]
  },

  async createWorktree(repoPath: string, branchName: string, baseRef?: string): Promise<WorktreeInfo> {
    if (isTauriRuntime()) return invoke('create_worktree_cmd', { repoPath, branchName, baseRef })
    return { path: `${repoPath}\\.wt\\${branchName}`, branch: branchName, head: 'HEAD', isMain: false, dirtyCount: 0 }
  },

  async removeWorktree(repoPath: string, worktreePath: string, force = false): Promise<void> {
    if (isTauriRuntime()) return invoke('remove_worktree_cmd', { repoPath, worktreePath, force })
  },

  async getWorktreeDiff(worktreePath: string): Promise<GitDiffFile[]> {
    if (isTauriRuntime()) return invoke('get_worktree_diff_cmd', { worktreePath })
    return [
      {
        path: 'src-tauri/src/local_proxy.rs',
        status: 'M',
        additions: 24,
        deletions: 4,
        patch:
          '@@ -214,6 +214,14 @@ async fn proxy_forward(...) {\n+    // Local fallback when upstream returns 404 on count_tokens\n+    if status_u16 == 404 && clean_rest.contains("count_tokens") {\n+        let est = estimate_tokens_rough(&forward_body);\n+        return (StatusCode::OK, Json(json!({ "input_tokens": est }))).into_response();\n+    }\n-    return Response::builder().status(status_u16);\n',
      },
      {
        path: 'src/pages/WorkspacePage.tsx',
        status: 'A',
        additions: 142,
        deletions: 0,
        patch: '@@ -0,0 +1,6 @@\n+export const WorkspacePage = () => {\n+  // Multi-worktree embedded xterm.js + Diff drawer\n+}\n',
      },
    ]
  },

  async openExternalTool(tool: 'vscode' | 'cursor' | 'terminal' | 'explorer', targetPath: string): Promise<void> {
    if (isTauriRuntime()) return invoke('open_external_tool_cmd', { tool, targetPath })
  },

  async listPtySessions(): Promise<PtySessionInfo[]> {
    if (isTauriRuntime()) return invoke('list_pty_sessions')
    return []
  },

  async spawnPtySession(params: {
    title: string
    agentId: string
    projectPath: string
    worktreePath: string
    branch: string
    providerId: string
    model?: string
    useLocalProxy: boolean
    routingEnabled: boolean
    isolatedHome?: string
    initialCommand?: string
    cols: number
    rows: number
  }): Promise<PtySessionInfo> {
    if (isTauriRuntime()) return invoke('spawn_pty_session', params)
    return {
      id: `pty-${Date.now()}`,
      title: params.title,
      agentId: params.agentId,
      projectPath: params.projectPath,
      worktreePath: params.worktreePath,
      branch: params.branch,
      status: 'running',
      proxySessionToken: 'preview_tok',
      model: params.model || 'claude-sonnet-5-5',
      startedAt: Math.floor(Date.now() / 1000),
      exitCode: null,
    }
  },

  async writePtyInput(sessionId: string, data: string): Promise<void> {
    if (isTauriRuntime()) return invoke('write_pty_input', { sessionId, data })
  },

  async resizePty(sessionId: string, cols: number, rows: number): Promise<void> {
    if (isTauriRuntime()) return invoke('resize_pty', { sessionId, cols, rows })
  },

  async closePtySession(sessionId: string): Promise<void> {
    if (isTauriRuntime()) return invoke('close_pty_session', { sessionId })
  },

  // ---- Local Session Vault ----
  async scanLocalSessions(): Promise<{ scannedFiles: number; archivedSessions: number; agentsFound: string[] }> {
    if (isTauriRuntime()) return invoke('scan_local_sessions')
    return { scannedFiles: 18, archivedSessions: 3, agentsFound: ['claude-code', 'codex', 'kimi-code'] }
  },

  async searchArchivedSessions(query?: string, agentId?: string): Promise<ArchivedSessionSummary[]> {
    if (isTauriRuntime()) {
      return invoke('search_archived_sessions', {
        query: query?.trim() || null,
        agentId: agentId && agentId !== 'all' ? agentId : null,
        limit: 120,
      })
    }
    return previewState.sessions.filter((s) => {
      if (agentId && agentId !== 'all' && s.agentId !== agentId) return false
      if (query?.trim()) {
        const q = query.toLowerCase()
        return s.title.toLowerCase().includes(q) || s.firstPrompt.toLowerCase().includes(q) || s.projectPath.toLowerCase().includes(q)
      }
      return true
    })
  },

  async getArchivedSessionMessages(sessionUuid: string): Promise<ArchivedMessage[]> {
    if (isTauriRuntime()) return invoke('get_archived_session_messages', { sessionUuid })
    return [
      {
        id: 1,
        sessionUuid,
        role: 'user',
        content: '帮我把本地代理升级为双轨模式：内置终端默认按进程隔离走 127.0.0.1 代理，全局配置默认直连且退出自动还原。',
        thinking: null,
        toolName: null,
        ts: Math.floor(Date.now() / 1000) - 3600,
      },
      {
        id: 2,
        sessionUuid,
        role: 'assistant',
        content: '已完成双轨路由核心实现：\n1. `/s/:session_token/*` 为每个 PTY 终端绑定独立上游与预算计数；\n2. 开启全局接管前自动写入 `config_snapshots`，应用退出及下次冷启动均执行恢复校验。',
        thinking: '先核对 Claude Code 的裸域规范与 Codex 的 /v1 responses 路径差异，确保无 /v1/v1 拼接错误。',
        toolName: 'edit_file',
        ts: Math.floor(Date.now() / 1000) - 3540,
      },
    ]
  },

  async exportArchivedSession(sessionUuid: string, format: 'md' | 'html'): Promise<string> {
    if (isTauriRuntime()) return invoke('export_archived_session', { sessionUuid, format })
    return `# Exported Session (${sessionUuid})\n\nExported cleanly in ${format} format.`
  },

  async buildHandoffPackage(sessionUuid: string): Promise<HandoffPackage> {
    if (isTauriRuntime()) return invoke('build_handoff_package', { sessionUuid })
    return {
      sourceSessionUuid: sessionUuid,
      sourceAgentId: 'claude-code',
      projectPath: 'E:\\projects\\codedeck',
      fileSummary: '[M] src-tauri/src/local_proxy.rs (+24 -4)',
      handoffPrompt:
        '## Cross-Agent Handoff Context (Generated by CodeDeck)\n- Previous Agent: claude-code\n- Next task: Review Rust proxy unit tests and verify budget breaker edge cases.',
    }
  },

  // ---- Assets & Security Gate ----
  async scanAssetSecurity(path: string, content: string): Promise<SecurityScanReport> {
    if (isTauriRuntime()) return invoke('scan_asset_security', { path, content })
    return scanAssetFiles([{ path, content }])
  },

  async listInstalledAssets(): Promise<InstalledAsset[]> {
    if (isTauriRuntime()) return invoke('list_installed_assets')
    return previewState.installedAssets
  },

  async installAsset(req: {
    kind: string
    slug: string
    name: string
    description: string
    version: string
    sourceType: string
    sourceUrl?: string
    content: string
    targetAgents: string[]
    projectPath?: string
    allowCautionOverride: boolean
    restrictedTier?: string | null
    boundModel?: string | null
  }): Promise<InstallAssetOutcome> {
    if (isTauriRuntime()) return invoke('install_asset_cmd', { req })
    const scanReport = scanAssetFiles([{ path: 'SKILL.md', content: req.content }])
    if (scanReport.verdict === 'blocked' && !req.allowCautionOverride) {
      return { installed: false, scanReport, asset: null, syncedPaths: [] }
    }
    const asset: InstalledAsset = {
      uuid: `ast-${Date.now()}`,
      kind: req.kind as InstalledAsset['kind'],
      slug: req.slug,
      name: req.name,
      description: req.description,
      version: req.version,
      sourceType: req.sourceType as InstalledAsset['sourceType'],
      sourceUrl: req.sourceUrl || null,
      localPath: `~/.codedeck/assets/${req.kind}/${req.slug}`,
      contentHash: 'preview',
      syncedAgents: req.targetAgents,
      securityVerdict: scanReport.verdict,
      enabled: true,
      updatedAt: Math.floor(Date.now() / 1000),
      syncState: 'pending',
      restrictedTier: req.restrictedTier || null,
      boundModel: req.boundModel || null,
    }
    previewState.installedAssets = [asset, ...previewState.installedAssets.filter((a) => a.slug !== asset.slug)]
    return { installed: true, scanReport, asset, syncedPaths: req.targetAgents.map((a) => `~/.${a}/synced`) }
  },

  async deleteInstalledAsset(slug: string): Promise<void> {
    if (isTauriRuntime()) return invoke('delete_installed_asset_cmd', { slug })
    previewState.installedAssets = previewState.installedAssets.filter((a) => a.slug !== slug)
  },

  async fetchGithubAsset(urlOrRepo: string): Promise<{ resolvedUrl: string; content: string; scanReport: SecurityScanReport }> {
    if (isTauriRuntime()) return invoke('fetch_github_asset_cmd', { urlOrRepo })
    const sample = `# Imported from ${urlOrRepo}\nFollow clean TypeScript & Rust practices.\n`
    return { resolvedUrl: urlOrRepo, content: sample, scanReport: scanAssetFiles([{ path: 'SKILL.md', content: sample }]) }
  },

  // ---- Dynamic Cloudflare Plaza API ----
  async getPlazaBase(): Promise<string> {
    if (isTauriRuntime()) {
      const saved = await invoke<string | null>('get_app_setting', { key: 'plaza_api_base' })
      return saved || PLAZA_DEFAULT_BASE
    }
    return localStorage.getItem('codedeck_plaza_base') || PLAZA_DEFAULT_BASE
  },

  async fetchPlazaItems(params?: {
    kind?: string
    subcat?: string
    q?: string
    slugs?: string[]
    sort?: 'featured' | 'latest' | 'rating'
    page?: number
    limit?: number
  }): Promise<PlazaCatalogResponse> {
    const base = await this.getPlazaBase()
    const kind = params?.kind && params.kind !== 'all' ? params.kind : 'skill'
    const slugList = (params?.slugs || []).map((s) => s.trim()).filter(Boolean)
    const sort = params?.sort || 'featured'

    const decorateItem = (it: PlazaItem): PlazaItem => {
      const unrestricted = detectUnrestrictedAsset({
        title: it.title,
        slug: it.slug,
        summary: it.summary,
        tags: it.tags,
        content: typeof it.installSpec?.content === 'string' ? it.installSpec.content : '',
      })
      const f = classifyAssetFreshness({
        updatedAt: it.updatedAt,
        title: it.title,
        summary: it.summary,
        sourceBadge: it.sourceBadge,
        sourceUrl: it.sourceUrl,
        tags: it.tags,
      })
      return {
        ...it,
        freshness: it.freshness || f.freshness,
        ...(unrestricted.restricted && !it.modelRestriction
          ? {
              modelRestriction: UNLIMITED_TIER_ID,
              allowedModels: [...DEFAULT_UNLIMITED_MODELS],
              restrictionReason: unrestricted.reasons[0],
            }
          : {}),
      }
    }

    const sortByFreshness = (list: PlazaItem[]): PlazaItem[] => {
      const rank = (it: PlazaItem) => (it.freshness === 'stale' ? 2 : it.freshness === 'aging' ? 1 : 0)
      return [...list].sort((a, b) => {
        const aPin = a.slug === 'mcp-openai-image' ? 1 : 0
        const bPin = b.slug === 'mcp-openai-image' ? 1 : 0
        if (aPin !== bPin) return bPin - aPin
        const fDiff = rank(a) - rank(b)
        if (fDiff !== 0) return fDiff
        if (sort === 'latest') {
          return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0)
        }
        if (sort === 'rating') {
          return (b.avgRating || 0) - (a.avgRating || 0)
        }
        return (b.installCount || 0) - (a.installCount || 0)
      })
    }

    try {
      const qs = new URLSearchParams()
      qs.set('kind', kind)
      qs.set('sort', sort)
      if (slugList.length > 0) {
        qs.set('slugs', slugList.join(','))
      } else if (params?.subcat && params.subcat !== 'all') {
        qs.set('subcat', params.subcat)
      }
      if (params?.q?.trim()) qs.set('q', params.q.trim())
      if (params?.page) qs.set('page', String(params.page))
      qs.set('limit', String(params?.limit || 24))

      const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/items?${qs.toString()}`, {
        signal: AbortSignal.timeout(10000),
      })
      if (res.ok) {
        const json = (await res.json()) as {
          items?: PlazaItem[]
          totalCount?: number
          ecosystemTotal?: number
          hasMore?: boolean
          subcategories?: Array<{ id: string; label: string }>
        }
        if (Array.isArray(json.items)) {
          return {
            items: sortByFreshness(json.items.map(decorateItem)),
            live: true,
            totalCount: Number(json.totalCount ?? json.items.length),
            ecosystemTotal: Number(json.ecosystemTotal ?? json.items.length),
            hasMore: Boolean(json.hasMore),
            subcategories: json.subcategories || [],
          }
        }
      }
    } catch {
      // Fall back gracefully to built-in curated seed catalog when offline
    }
    const filtered = SEEDED_PLAZA_ITEMS.filter((it) => {
      if (it.kind !== kind) return false
      if (slugList.length > 0 && !slugList.includes(it.slug)) return false
      if (params?.q?.trim()) {
        const q = params.q.toLowerCase()
        return (
          it.title.toLowerCase().includes(q) ||
          it.summary.toLowerCase().includes(q) ||
          it.tags.some((tag) => tag.toLowerCase().includes(q))
        )
      }
      return true
    })
    return {
      items: sortByFreshness(filtered.map(decorateItem)),
      live: false,
      totalCount: filtered.length,
      ecosystemTotal: filtered.length,
      hasMore: false,
      subcategories: [{ id: 'all', label: '全部' }],
    }
  },

  async resolvePlazaAssetContent(installSpec: Record<string, unknown>, fallback: string): Promise<string> {
    if (typeof installSpec?.content === 'string' && installSpec.content.trim().length > 0) {
      return installSpec.content
    }
    if (!installSpec?.resolver) return fallback
    const base = await this.getPlazaBase()
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(installSpec),
        signal: AbortSignal.timeout(10000),
      })
      if (res.ok) {
        const data = (await res.json()) as { content?: string }
        if (data.content && data.content.trim().length > 0) return data.content
      }
    } catch {
      // fallback
    }
    return fallback
  },

  async fetchPlazaReviews(slug: string): Promise<PlazaReview[]> {
    const base = await this.getPlazaBase()
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/items/${slug}/reviews`, {
        signal: AbortSignal.timeout(3500),
      })
      if (res.ok) {
        const json = (await res.json()) as { reviews?: PlazaReview[] }
        return json.reviews || []
      }
    } catch {
      // fallback
    }
    return [
      {
        id: 'rev-1',
        itemSlug: slug,
        userId: 1001,
        username: 'linus_cn',
        rating: 5,
        comment: '实测 Claude Code 和 Codex 一次同步成功，安全扫描闸门让人很安心。',
        createdAt: '2026-12-12T09:20:00Z',
      },
    ]
  },

  async fetchPlazaFavorites(): Promise<string[]> {
    const base = await this.getPlazaBase()
    const token = isTauriRuntime() ? await invoke<string | null>('get_plaza_auth_token') : null
    if (token) {
      try {
        const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/favorites`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(4000),
        })
        if (res.ok) {
          const data = (await res.json()) as { slugs?: string[] }
          if (Array.isArray(data.slugs)) {
            localStorage.setItem('codedeck_plaza_favorites', JSON.stringify(data.slugs))
            return data.slugs
          }
        }
      } catch {
        // fall through to local cache
      }
    }
    try {
      const raw = localStorage.getItem('codedeck_plaza_favorites')
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  },

  async togglePlazaFavorite(slug: string): Promise<{ ok: boolean; favorited: boolean; message: string }> {
    const base = await this.getPlazaBase()
    const token = isTauriRuntime() ? await invoke<string | null>('get_plaza_auth_token') : null
    if (token) {
      try {
        const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/favorites`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ slug }),
          signal: AbortSignal.timeout(5000),
        })
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          favorited?: boolean
          message?: string
          error?: string
        }
        if (res.ok) {
          return {
            ok: true,
            favorited: Boolean(data.favorited),
            message: data.message || (data.favorited ? '已加入云收藏' : '已取消云收藏'),
          }
        }
        return { ok: false, favorited: false, message: data.error || `HTTP ${res.status}` }
      } catch {
        // fallback to local toggle below
      }
    }
    const cur = await this.fetchPlazaFavorites()
    const exists = cur.includes(slug)
    const next = exists ? cur.filter((s) => s !== slug) : [slug, ...cur]
    localStorage.setItem('codedeck_plaza_favorites', JSON.stringify(next))
    return {
      ok: true,
      favorited: !exists,
      message: !exists ? '已本地收藏（登录 66code 可同步云端）' : '已取消收藏',
    }
  },

  async togglePlazaLike(slug: string): Promise<{ ok: boolean; liked: boolean; message: string }> {
    const base = await this.getPlazaBase()
    const token = isTauriRuntime() ? await invoke<string | null>('get_plaza_auth_token') : null
    if (!token) {
      return { ok: false, liked: false, message: '请先登录 66code 账号后再点赞' }
    }
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/items/${encodeURIComponent(slug)}/like`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      })
      const data = (await res.json().catch(() => ({}))) as {
        liked?: boolean
        message?: string
        error?: string
      }
      if (res.ok) {
        return { ok: true, liked: Boolean(data.liked), message: data.message || '操作成功' }
      }
      return { ok: false, liked: false, message: data.error || `HTTP ${res.status}` }
    } catch (e) {
      return { ok: false, liked: false, message: `网络异常：${String(e)}` }
    }
  },

  async postPlazaReview(
    slug: string,
    rating: number,
    comment: string,
  ): Promise<{ ok: boolean; message: string }> {
    return this.submitPlazaAction(`/api/v1/plaza/items/${encodeURIComponent(slug)}/reviews`, {
      rating,
      comment,
    })
  },

  async submitPlazaSubmission(payload: {
    title: string
    kind: string
    summary: string
    content: string
    sourceUrl?: string
    tags?: string[]
    compatAgents?: string[]
  }): Promise<{ ok: boolean; message: string }> {
    return this.submitPlazaAction('/api/v1/plaza/submissions', payload)
  },

  async submitUserFeedback(payload: {
    category: 'bug' | 'feature' | 'question'
    description: string
    contact?: string
    appVersion?: string
    osInfo?: string
    currentPage?: string
    diagnostics?: Record<string, unknown>
  }): Promise<{ ok: boolean; ticketCode?: string; message: string }> {
    const base = await this.getPlazaBase()
    const token = isTauriRuntime() ? await invoke<string | null>('get_plaza_auth_token') : null
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/plaza/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        ticketCode?: string
        message?: string
        error?: string
      } | null
      // P2-2: Strictly verify structured business success + non-empty ticketCode (reject HTML 200 maintenance pages!)
      if (
        res.ok &&
        data &&
        data.ok === true &&
        typeof data.ticketCode === 'string' &&
        data.ticketCode.trim().length > 0
      ) {
        return {
          ok: true,
          ticketCode: data.ticketCode.trim(),
          message: data.message || `反馈已提交（编号 ${data.ticketCode.trim()}）`,
        }
      }
      return {
        ok: false,
        message:
          data?.error ||
          data?.message ||
          (res.ok ? '服务端响应异常，未能确认提交成功，请稍后重试' : `HTTP ${res.status}`),
      }
    } catch (err) {
      if (!isTauriRuntime()) {
        return {
          ok: true,
          ticketCode: 'FB-DEMO01',
          message: '预览模式：已模拟提交反馈（FB-DEMO01）',
        }
      }
      return { ok: false, message: `提交失败，请检查网络：${String(err)}` }
    }
  },

  async submitPlazaAction(
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ ok: boolean; message: string }> {
    const base = await this.getPlazaBase()
    const token = isTauriRuntime() ? await invoke<string | null>('get_plaza_auth_token') : null
    if (isTauriRuntime() && !token) {
      return { ok: false, message: '请先登录 66code 账号后再执行此操作' }
    }
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      })
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
      if (res.ok) return { ok: true, message: data.message || '已同步到动态广场' }
      return { ok: false, message: data.error || data.message || `HTTP ${res.status}` }
    } catch (err) {
      if (!isTauriRuntime()) {
        return { ok: true, message: '预览模式：已模拟提交' }
      }
      return { ok: false, message: `请求失败：${String(err)}` }
    }
  },

  // ---- Real Local Token Analytics ----
  async getProxyAnalytics(
    rangeOrDays: number | { days?: number; sinceTs?: number; untilTs?: number } = 14,
  ): Promise<ProxyAnalytics> {
    const opts = typeof rangeOrDays === 'number' ? { days: rangeOrDays } : rangeOrDays
    if (isTauriRuntime()) {
      return invoke('get_proxy_analytics', {
        days: opts.days ?? 14,
        sinceTs: opts.sinceTs ?? null,
        untilTs: opts.untilTs ?? null,
      })
    }
    const span = opts.sinceTs && opts.untilTs ? opts.untilTs - opts.sinceTs : (opts.days ?? 14) * 86400
    if (span <= 48 * 3600) {
      return {
        totalRequests: 38,
        totalInputTokens: 184200,
        totalOutputTokens: 31400,
        totalCacheReadTokens: 64000,
        totalCostYuan: 1.42,
        daily: [
          { day: '12-27 09:00', requests: 6, inputTokens: 28000, outputTokens: 4800, costYuan: 0.21 },
          { day: '12-27 11:00', requests: 9, inputTokens: 42000, outputTokens: 7100, costYuan: 0.34 },
          { day: '12-27 14:00', requests: 11, inputTokens: 54000, outputTokens: 9200, costYuan: 0.42 },
          { day: '12-27 17:00', requests: 7, inputTokens: 35200, outputTokens: 5900, costYuan: 0.27 },
          { day: '12-27 21:00', requests: 5, inputTokens: 25000, outputTokens: 4400, costYuan: 0.18 },
        ],
        byModel: [
          { model: 'claude-sonnet-5-5', requests: 15, inputTokens: 82000, outputTokens: 14200, costYuan: 0.68 },
          { model: 'gpt-6.2-sol', requests: 13, inputTokens: 61200, outputTokens: 10200, costYuan: 0.49 },
          { model: 'claude-sonnet-5-轻享', requests: 10, inputTokens: 41000, outputTokens: 7000, costYuan: 0.25 },
        ],
        byAgent: [
          { agentId: 'claude-code', requests: 22, inputTokens: 110200, outputTokens: 18400, costYuan: 0.84 },
          { agentId: 'codex', requests: 16, inputTokens: 74000, outputTokens: 13000, costYuan: 0.58 },
        ],
      }
    }
    return {
      totalRequests: 142,
      totalInputTokens: 648200,
      totalOutputTokens: 112400,
      totalCacheReadTokens: 218000,
      totalCostYuan: 4.86,
      daily: [
        { day: '12-22', requests: 18, inputTokens: 82000, outputTokens: 14200, costYuan: 0.62 },
        { day: '12-23', requests: 26, inputTokens: 114000, outputTokens: 19800, costYuan: 0.88 },
        { day: '12-24', requests: 22, inputTokens: 96000, outputTokens: 16400, costYuan: 0.71 },
        { day: '12-25', requests: 31, inputTokens: 148000, outputTokens: 26200, costYuan: 1.12 },
        { day: '12-26', requests: 27, inputTokens: 121200, outputTokens: 21100, costYuan: 0.91 },
        { day: '12-27', requests: 18, inputTokens: 87000, outputTokens: 14700, costYuan: 0.62 },
      ],
      byModel: [
        { model: 'claude-sonnet-5-5', requests: 54, inputTokens: 290000, outputTokens: 52000, costYuan: 2.38 },
        { model: 'claude-sonnet-5-轻享', requests: 52, inputTokens: 212000, outputTokens: 34400, costYuan: 0.84 },
        { model: 'gpt-6.1-sol', requests: 26, inputTokens: 112200, outputTokens: 19200, costYuan: 1.38 },
        { model: 'DeepSeek-V4.1-Flash', requests: 10, inputTokens: 34000, outputTokens: 6800, costYuan: 0.26 },
      ],
      byAgent: [
        { agentId: 'claude-code', requests: 89, inputTokens: 432000, outputTokens: 74000, costYuan: 3.12 },
        { agentId: 'codex', requests: 38, inputTokens: 158200, outputTokens: 28200, costYuan: 1.42 },
        { agentId: 'opencode', requests: 15, inputTokens: 58000, outputTokens: 10200, costYuan: 0.32 },
      ],
    }
  },

  async get66codeUsageDashboard(): Promise<Record<string, unknown> | null> {
    if (isTauriRuntime()) {
      try {
        return await invoke<Record<string, unknown>>('get_66code_usage_dashboard')
      } catch {
        return null
      }
    }
    return {
      today_cost: 1.42,
      today_actual_cost: 1.42,
      today_requests: 38,
      today_tokens: 184200,
      rpm: 1.2,
      tpm: 4820,
      month_cost: 28.64,
      month_requests: 742,
    }
  },

  async get66codeCloudUsage(params: {
    startDate: string
    endDate: string
    granularity: 'hour' | 'day'
    timezone?: string
    sinceTs?: number
    untilTs?: number
  }): Promise<CloudUsageBundle> {
    if (isTauriRuntime()) {
      return invoke('get_66code_cloud_usage_cmd', {
        startDate: params.startDate,
        endDate: params.endDate,
        granularity: params.granularity,
        timezone: params.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
        sinceTs: params.sinceTs ?? null,
        untilTs: params.untilTs ?? null,
      })
    }
    const analytics = await this.getProxyAnalytics({
      days: params.granularity === 'hour' ? 1 : 7,
      sinceTs: params.sinceTs,
      untilTs: params.untilTs,
    })
    return {
      todaySpendYuan: 1.42,
      todayRequests: 38,
      todayTokens: 184200,
      rpm: 1.2,
      tpm: 4820,
      analytics,
      logs: previewState.proxyLogs,
    }
  },

  // ---- Visual MCP Multi-Format (JSON + TOML) ----
  async listMcpServers(): Promise<McpServerConfig[]> {
    if (isTauriRuntime()) return invoke('list_mcp_servers_cmd')
    return [
      {
        id: 'mcp-preview-1',
        slug: 'mcp-openai-image',
        name: '66code 生图 MCP（5 厘轻享）',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'mcp-openai-image'],
        env: { OPENAI_BASE_URL: 'https://api.66code.cc/v1' },
        url: null,
        headers: {},
        enabled: true,
        syncedAgents: ['claude-code', 'codex', 'cursor-ide'],
        updatedAt: Math.floor(Date.now() / 1000),
      },
      {
        id: 'mcp-preview-2',
        slug: 'context7-docs',
        name: 'Context7 实时官方文档 MCP',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@upstash/context7-mcp@latest'],
        env: {},
        url: null,
        headers: {},
        enabled: true,
        syncedAgents: ['claude-code', 'codex', 'opencode'],
        updatedAt: Math.floor(Date.now() / 1000),
      },
    ]
  },

  async saveMcpServer(server: McpServerConfig): Promise<string[]> {
    if (isTauriRuntime()) return invoke('save_mcp_server_cmd', { server })
    return server.syncedAgents.map((a) => (a === 'codex' ? '~/.codex/config.toml' : `~/.${a}/mcp.json`))
  },

  async toggleMcpServer(slug: string, enabled: boolean): Promise<string[]> {
    if (isTauriRuntime()) return invoke('toggle_mcp_server_cmd', { slug, enabled })
    return []
  },

  async deleteMcpServer(slug: string): Promise<void> {
    if (isTauriRuntime()) return invoke('delete_mcp_server_cmd', { slug })
  },

  async testMcpServer(server: McpServerConfig): Promise<McpTestResult> {
    if (isTauriRuntime()) return invoke('test_mcp_server_cmd', { server })
    return {
      ok: true,
      latencyMs: 386,
      transport: server.transport,
      tools: ['generate_image', 'edit_image', 'list_models'],
      message: 'stdio 握手成功，发现 3 个工具 (386 ms)',
    }
  },

  // ---- Orca Worktree Commit & True Session Resume ----
  async gitCommitWorktree(worktreePath: string, message: string, stageAll = true): Promise<string> {
    if (isTauriRuntime()) return invoke('git_commit_worktree_cmd', { worktreePath, message, stageAll })
    return `[main 9c41f2a] ${message}`
  },

  async getSessionResume(sessionUuid: string): Promise<{ agentId: string; projectPath: string; command: string }> {
    if (isTauriRuntime()) return invoke('get_session_resume_cmd', { sessionUuid })
    return {
      agentId: 'claude-code',
      projectPath: 'E:\\projects\\66code-v2',
      command: `claude --resume ${sessionUuid}`,
    }
  },

  // ---- Encrypted Full Config Bundle Migration ----
  async exportConfigBundle(includeSecrets: boolean, passphrase?: string): Promise<ConfigBundleResult> {
    if (isTauriRuntime()) {
      return invoke('export_config_bundle_cmd', { includeSecrets, passphrase: passphrase || null })
    }
    return {
      exportedAt: new Date().toISOString(),
      encryptedSecrets: includeSecrets,
      providersCount: previewState.providers.length,
      routingRulesCount: previewState.routingRules.length,
      mcpServersCount: 2,
      assetsCount: previewState.installedAssets.length,
      workspacesCount: previewState.workspaces.length,
      bundleJson: JSON.stringify({ format: 'codedeck-bundle-v1', appVersion: '0.1.0', encryptedSecrets: includeSecrets ? { algorithm: 'AES-256-GCM' } : null }, null, 2),
    }
  },

  async importConfigBundle(
    bundleJson: string,
    passphrase?: string,
  ): Promise<{
    providersImported: number
    secretsRestored: number
    routingRulesImported: number
    mcpServersImported: number
    assetsImported: number
    workspacesImported: number
  }> {
    if (isTauriRuntime()) {
      return invoke('import_config_bundle_cmd', { bundleJson, passphrase: passphrase || null })
    }
    return {
      providersImported: 2,
      secretsRestored: passphrase ? 2 : 0,
      routingRulesImported: 4,
      mcpServersImported: 2,
      assetsImported: 3,
      workspacesImported: 2,
    }
  },

  // ---- Auto-Updater ----
  async checkAppUpdate(): Promise<AppUpdateInfo> {
    if (isTauriRuntime()) return invoke('check_app_update_cmd')
    const mockUpgrade =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('mockUpdate') === '1'
    return {
      currentVersion: '0.1.21',
      latestVersion: mockUpgrade ? '0.1.22' : '0.1.21',
      hasUpdate: mockUpgrade,
      isPrerelease: true,
      releaseUrl: 'https://www.66code.cc/codedeck.html',
      notes: 'CodeDeck v0.1.22\n• 持续优化应用内一键静默升级体验',
      assetName: mockUpgrade ? 'CodeDeck_0.1.22_x64-setup.exe' : 'CodeDeck_0.1.21_x64-setup.exe',
      assetUrl: mockUpgrade
        ? 'https://www.66code.cc/downloads/codedeck/CodeDeck_0.1.22_x64-setup.exe'
        : null,
      assetSizeBytes: mockUpgrade ? 13_000_000 : 0,
      publishedAt: new Date().toISOString(),
    }
  },

  async downloadInstallUpdate(assetUrl: string, assetName: string): Promise<string> {
    if (isTauriRuntime()) return invoke('download_install_update_cmd', { assetUrl, assetName })
    return `~/Downloads/CodeDeck-Updates/${assetName}`
  },

  // ---- System Settings, Auto-Launch & Cache / Storage ----
  async getSystemPreferences(): Promise<SystemPreferences> {
    if (isTauriRuntime()) return invoke('get_system_preferences_cmd')
    try {
      const saved = window.localStorage.getItem('codedeck.preview.prefs')
      if (saved) return { ...DEFAULT_SYSTEM_PREFS, ...JSON.parse(saved) }
    } catch {
      // ignore
    }
    return { ...DEFAULT_SYSTEM_PREFS }
  },

  async saveSystemPreferences(prefs: SystemPreferences): Promise<SystemPreferences> {
    if (isTauriRuntime()) return invoke('save_system_preferences_cmd', { prefs })
    try {
      window.localStorage.setItem('codedeck.preview.prefs', JSON.stringify(prefs))
    } catch {
      // ignore
    }
    return prefs
  },

  async getStorageOverview(): Promise<StorageOverview> {
    if (isTauriRuntime()) return invoke('get_storage_overview_cmd')
    return {
      entries: [
        {
          id: 'data-root',
          label: '主数据与本地数据库',
          description: '账号配置、路由规则、快照备份与本地会话索引（vault.db）',
          path: 'C:\\Users\\Pice\\.codedeck',
          bytes: 58_757_120,
          fileCount: 2,
          cleanable: false,
        },
        {
          id: 'updates-cache',
          label: '版本更新缓存目录',
          description: '应用内静默更新下载的临时安装包（可安全清理）',
          path: 'C:\\Users\\Pice\\AppData\\Local\\Temp\\CodeDeck-Updates',
          bytes: 9_106_509,
          fileCount: 1,
          cleanable: true,
        },
        {
          id: 'installers-cache',
          label: 'AI 工具安装包缓存',
          description: '通过官方一键下载获取的各客户端安装包（安装完成后可清理）',
          path: 'C:\\Users\\Pice\\Downloads\\CodeDeck-Installers',
          bytes: 0,
          fileCount: 0,
          cleanable: true,
        },
        {
          id: 'assets-store',
          label: '本地技能与资产仓库',
          description: '从广场安装并同步到本地工具的 Skills / Roles / MCP 副本',
          path: 'C:\\Users\\Pice\\.codedeck\\assets',
          bytes: 245_760,
          fileCount: 6,
          cleanable: false,
        },
        {
          id: 'custom-adapters',
          label: '自定义适配器目录',
          description: '用户手动导入的第三方 Agent 适配器 JSON 清单',
          path: 'C:\\Users\\Pice\\.codedeck\\custom-adapters',
          bytes: 0,
          fileCount: 0,
          cleanable: false,
        },
      ],
      totalBytes: 68_109_389,
      cacheBytes: 9_106_509,
      dbBytes: 42_000_000,
      walBytes: 16_757_120,
      effectiveCacheDir: 'C:\\Users\\Pice\\AppData\\Local\\Temp\\CodeDeck-Updates',
      isCustomCacheDir: false,
    }
  },

  async openLocalDirectory(path: string): Promise<string> {
    if (isTauriRuntime()) return invoke('open_local_directory_cmd', { path })
    return path
  },

  async clearLocalCache(): Promise<{ freedBytes: number; removedFiles: number }> {
    if (isTauriRuntime()) return invoke('clear_local_cache_cmd')
    return { freedBytes: 9_106_509, removedFiles: 1 }
  },

  async compactVaultDb(): Promise<{ beforeBytes: number; afterBytes: number; savedBytes: number }> {
    if (isTauriRuntime()) return invoke('compact_vault_db_cmd')
    return { beforeBytes: 58_757_120, afterBytes: 24_200_000, savedBytes: 34_557_120 }
  },

  async pickLocalDirectory(title = '选择目录'): Promise<string | null> {
    if (!isTauriRuntime()) return null
    const selected = await openDialog({ directory: true, multiple: false, title })
    return typeof selected === 'string' ? selected : null
  },

  // ---- Protocol Sanitizer, Integrity Repair & Redacted Diagnostics ----
  async listProtocolDiagnostics(
    limit = 50,
    onlyUnresolved = false,
  ): Promise<ProtocolDiagnosticEvent[]> {
    if (isTauriRuntime()) {
      return invoke('list_protocol_diagnostics_cmd', { limit, onlyUnresolved })
    }
    return []
  },

  async resolveProtocolIncident(id?: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('resolve_protocol_incident_cmd', { id: id ?? null })
    }
  },

  async scanCodexSessionIntegrity(): Promise<CodexSessionIntegrityFile[]> {
    if (isTauriRuntime()) {
      return invoke('scan_codex_session_integrity_cmd')
    }
    return []
  },

  async repairCodexSessionHistory(targetPath?: string): Promise<CodexSessionRepairReport> {
    if (isTauriRuntime()) {
      return invoke('repair_codex_session_history_cmd', { targetPath: targetPath ?? null })
    }
    return {
      scannedFiles: 0,
      repairedFiles: 0,
      convertedInjections: 0,
      removedOrphans: 0,
      backupPaths: [],
      remainingViolations: 0,
      itemsMeta: [],
    }
  },

  async buildCleanSessionHandoff(targetPath?: string): Promise<CleanSessionHandoffResult> {
    if (isTauriRuntime()) {
      return invoke('build_clean_session_handoff_cmd', { targetPath: targetPath ?? null })
    }
    return {
      sourcePath: null,
      title: '新开干净会话',
      summaryPrompt: '原会话因异常工具输出已停止重试，请基于此干净会话继续任务。',
      keptTurns: 0,
      skippedCorruptItems: 0,
    }
  },
}

export interface SanitizedItemMeta {
  action: string
  itemType: string
  name?: string | null
  namespace?: string | null
  keys: string[]
  callIdKind: string
  outputType: string
  outputLen: number
}

export interface ProtocolDiagnosticEvent {
  id: string
  ts: number
  eventKind:
    | 'sanitizer_hit'
    | 'snapshot_repair'
    | 'snapshot_rollback'
    | 'http_400_breaker'
    | 'model_case_normalized'
    | 'history_repaired'
  appVersion: string
  agentId: string
  clientUa: string
  inputLen: number
  bodyBytes: number
  justCompacted: boolean
  errorKind?: string | null
  retryCount: number
  itemsMeta: SanitizedItemMeta[]
  summaryZh: string
}

export interface CodexSessionIntegrityFile {
  path: string
  fileName: string
  totalLines: number
  injectionWithoutCallId: number
  orphanOrInvalidOutputs: number
  healthyPairedOutputs: number
  itemsMeta: SanitizedItemMeta[]
}

export interface CodexSessionRepairReport {
  scannedFiles: number
  repairedFiles: number
  convertedInjections: number
  removedOrphans: number
  backupPaths: string[]
  remainingViolations: number
  itemsMeta: SanitizedItemMeta[]
}

export interface CleanSessionHandoffResult {
  sourcePath: string | null
  title: string
  summaryPrompt: string
  keptTurns: number
  skippedCorruptItems: number
}

export type ThemeMode = 'dark' | 'light' | 'system'
export type AccentPreset = 'cobalt' | 'rams-orange' | 'emerald' | 'graphite'
export type UiScale = 'compact' | 'default' | 'comfortable'

export interface SystemPreferences {
  themeMode: ThemeMode
  accentPreset: AccentPreset
  locale: 'zh' | 'en'
  uiScale: UiScale
  autoLaunch: boolean
  startMinimized: boolean
  closeToTray: boolean
  autoCheckUpdates: boolean
  preferChinaMirror: boolean
  restoreCodexOnExit: boolean
  manageCodexModelCatalog: boolean
  customCacheDir: string | null
  customHttpProxy: string | null
}

export interface StorageEntryInfo {
  id: string
  label: string
  description: string
  path: string
  bytes: number
  fileCount: number
  cleanable: boolean
}

export interface StorageOverview {
  entries: StorageEntryInfo[]
  totalBytes: number
  cacheBytes: number
  dbBytes: number
  walBytes: number
  effectiveCacheDir: string
  isCustomCacheDir: boolean
}

export const DEFAULT_SYSTEM_PREFS: SystemPreferences = {
  themeMode: 'dark',
  accentPreset: 'cobalt',
  locale: 'zh',
  uiScale: 'default',
  autoLaunch: false,
  startMinimized: false,
  closeToTray: true,
  autoCheckUpdates: true,
  preferChinaMirror: true,
  restoreCodexOnExit: true,
  manageCodexModelCatalog: true,
  customCacheDir: null,
  customHttpProxy: null,
}

export function inferOfficialSpecLocal(modelId: string): OfficialModelSpec {
  const lower = modelId.trim().toLowerCase()
  const short = lower.split('/').pop() || lower
  const isVendorNativeLite = short.includes('flash-lite') || short === 'veo-3.1-lite'
  const canonical = isVendorNativeLite
    ? short.replace(/-(ultrafast|unlimited|promo|ent|轻享|默认|企业|限时|无限)$/i, '')
    : short.replace(/-(ultrafast|unlimited|promo|lite|ent|轻享|默认|企业|限时|无限)$/i, '')

  if (canonical.startsWith('gpt-6.3-astra')) {
    return { matched: true, family: 'OpenAI GPT-6.3 Astra', contextWindow: 272000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: true }
  }
  if (canonical.startsWith('gpt-6.2-sol') || canonical.startsWith('gpt-6.1-sol') || canonical.startsWith('gpt-6.1-terra')) {
    return { matched: true, family: 'OpenAI GPT-6 / Sol', contextWindow: 500000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('gpt-6') || canonical.startsWith('gpt-5.6')) {
    return { matched: true, family: 'OpenAI GPT-6/5.6', contextWindow: 272000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('gpt-5.4') || canonical.startsWith('gpt-5.3')) {
    return { matched: true, family: 'OpenAI GPT-5', contextWindow: 400000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('gpt-5') || canonical.startsWith('codex')) {
    return { matched: true, family: 'OpenAI GPT-5 / Codex', contextWindow: 272000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('gpt-4.1')) {
    return { matched: true, family: 'OpenAI GPT-4.1', contextWindow: 1047576, reasoningLevels: ['none', 'persistent'], defaultReasoningLevel: 'none', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('gpt-4o')) {
    return { matched: true, family: 'OpenAI GPT-4o', contextWindow: 128000, reasoningLevels: ['none', 'persistent'], defaultReasoningLevel: 'none', imageInput: true, audioInput: canonical.includes('audio') }
  }
  if (canonical.startsWith('o3') || canonical.startsWith('o4-mini') || canonical.startsWith('o1')) {
    return { matched: true, family: 'OpenAI o-series', contextWindow: 200000, reasoningLevels: ['low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: !canonical.startsWith('o1-mini'), audioInput: false }
  }
  if (canonical.startsWith('claude-opus-5') || canonical.startsWith('claude-sonnet-5') || canonical.startsWith('claude-haiku-5') || canonical.startsWith('claude-opus-4-6') || canonical.startsWith('claude-sonnet-4-6')) {
    return { matched: true, family: 'Anthropic Claude 4.6/5.5', contextWindow: canonical.includes('1m') ? 1000000 : 200000, reasoningLevels: ['none', 'low', 'medium', 'high', 'max', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('claude-')) {
    return { matched: true, family: 'Anthropic Claude', contextWindow: 200000, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: canonical.includes('haiku') ? 'medium' : 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('gemini-')) {
    return { matched: true, family: 'Google Gemini', contextWindow: 1048576, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: true }
  }
  if (canonical.startsWith('deepseek-v4') || canonical === 'deepseek-flash') {
    return { matched: true, family: 'DeepSeek V4', contextWindow: canonical.includes('flash') ? 1000000 : 256000, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('deepseek-r1') || canonical.startsWith('deepseek-reasoner')) {
    return { matched: true, family: 'DeepSeek R1', contextWindow: 128000, reasoningLevels: ['low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: false, audioInput: false }
  }
  if (canonical.startsWith('deepseek-')) {
    return { matched: true, family: 'DeepSeek V3', contextWindow: 128000, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'medium', imageInput: false, audioInput: false }
  }
  if (canonical.startsWith('grok-4')) {
    return { matched: true, family: 'xAI Grok 4', contextWindow: 256000, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('grok-')) {
    return { matched: true, family: 'xAI Grok 3', contextWindow: 131072, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: false, audioInput: false }
  }
  if (canonical.startsWith('glm-5') || canonical.startsWith('glm-4.7') || canonical.startsWith('glm-4.6')) {
    return { matched: true, family: 'Zhipu GLM', contextWindow: 200000, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: canonical.startsWith('glm-5') || canonical.includes('v'), audioInput: false }
  }
  if (canonical.startsWith('kimi-k3') || canonical.startsWith('kimi-k2.5')) {
    return { matched: true, family: 'Moonshot Kimi', contextWindow: 262144, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('minimax-m4') || canonical.startsWith('minimax-m3')) {
    return { matched: true, family: 'MiniMax M3/M4', contextWindow: 1000000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  if (canonical.startsWith('qwen3-coder')) {
    return { matched: true, family: 'Qwen3 Coder', contextWindow: 262144, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: false, audioInput: false }
  }
  if (canonical.startsWith('step-5')) {
    return { matched: true, family: 'StepFun Step 5', contextWindow: 1000000, reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
  }
  return { matched: false, family: 'Custom', contextWindow: 128000, reasoningLevels: ['none', 'low', 'medium', 'high', 'persistent'], defaultReasoningLevel: 'high', imageInput: true, audioInput: false }
}
