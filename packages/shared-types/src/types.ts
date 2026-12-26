export type AgentTier = 'tier1-cli' | 'tier2-gui'

export type ProtocolKind = 'anthropic' | 'openai-responses' | 'openai-chat' | 'gemini' | 'multi'

export interface AgentInstallMethod {
  kind: 'npm' | 'pip' | 'uv' | 'script-sh' | 'script-ps1' | 'github-release' | 'official-url'
  command?: string
  mirrorCommand?: string
  windowsCommand?: string
  macosCommand?: string
  linuxCommand?: string
  directDownloadWindows?: string
  directDownloadMacos?: string
  directDownloadLinux?: string
  packageName?: string
  repo?: string
  url?: string
  windowsUrl?: string
  macosUrl?: string
  linuxUrl?: string
  requires?: Array<'node' | 'git' | 'python' | 'uv'>
  notes?: string
}

export interface AgentConfigRule {
  format: 'json' | 'toml' | 'yaml' | 'env-only' | 'cursor-vscdb' | 'none'
  pathTemplate: string
  protocol: ProtocolKind
  stripV1?: boolean
  appendV1?: boolean
  wireApi?: 'responses' | 'chat_completions' | 'messages'
  defaultModel?: string
  envKeys?: {
    baseUrl?: string
    apiKey?: string
    model?: string
    disableTelemetry?: Record<string, string>
  }
  configKeyMap?: Record<string, string>
}

export interface AgentSessionRule {
  format: 'claude-jsonl' | 'codex-jsonl' | 'opencode-sqlite' | 'gemini-json' | 'generic-jsonl' | 'none'
  pathTemplate: string
  resumeCommand?: string
  retentionWarningDays?: number
}

export interface AgentAssetTargets {
  skillsDir?: string
  rolesDir?: string
  mcpConfigPath?: string
  mcpJsonKey?: string
  rulesFile?: string
}

export interface AgentAdapterManifest {
  id: string
  name: string
  vendor: string
  tier: AgentTier
  category: 'coding-cli' | 'harness' | 'ide-gui' | 'office-agent' | 'design-agent'
  description: string
  descriptionEn: string
  homepage: string
  binary?: string
  versionArgs?: string[]
  detectPaths?: {
    windows?: string[]
    macos?: string[]
    linux?: string[]
  }
  install: AgentInstallMethod
  config: AgentConfigRule
  session: AgentSessionRule
  assets: AgentAssetTargets
  launchArgs?: string[]
  supportsEmbeddedPty: boolean
  supportsWorktree: boolean
  supportsCustomBaseUrl: boolean
  builtin?: boolean
}

export interface DetectedAgentStatus {
  adapter: AgentAdapterManifest
  installed: boolean
  version: string | null
  executablePath: string | null
  configExists: boolean
  configPath: string | null
  configuredProvider: string | null
  activeProfileId: string | null
  hasSnapshot: boolean
  doctorIssues: string[]
}

export type ProviderApiFormat = 'auto' | 'openai-chat' | 'anthropic' | 'openai-responses'

export interface ProviderConfig {
  id: string
  name: string
  kind: '66code' | 'anthropic' | 'openai' | 'gemini' | 'deepseek' | 'custom'
  apiFormat?: ProviderApiFormat
  baseUrl: string
  apiKeyMasked: string
  keychainRef: string
  enabled: boolean
  priority: number
  isBuiltin66code: boolean
  updatedAt: number
}

export interface SixSixCodeUser {
  id: number
  email: string
  username: string
  role: string
  balance: number
  concurrency: number
  status: string
}

export interface SixSixCodeApiKey {
  id: number
  user_id: number
  key: string
  name: string
  group_id: number | null
  status: 'active' | 'inactive' | 'quota_exhausted' | 'expired'
  allowed_models?: string[]
  last_used_at: string | null
  quota: number
  quota_used: number
  expires_at: string | null
  created_at: string
  rate_limit_5h: number
  rate_limit_1d: number
  rate_limit_7d: number
  usage_5h: number
  usage_1d: number
  usage_7d: number
  reset_5h_at: string | null
  reset_1d_at: string | null
}

export interface PricingInterval {
  tier_label: string
  per_request_price: number | null
  sort_order?: number
}

export interface PricingModel {
  model: string
  platform: string
  tier?: string
  billing_mode: 'token' | 'image' | 'video' | 'per_request'
  official_input_price: number | null
  official_output_price: number | null
  official_currency?: 'CNY' | 'USD'
  multiplier?: number | null
  input_price: number | null
  output_price: number | null
  per_request_price?: number | null
  intervals?: PricingInterval[] | null
}

export interface ChannelProbeItem {
  group_name: string
  primary_model: string
  primary_status: 'operational' | 'degraded' | 'error' | 'unknown'
  primary_latency_ms: number | null
  availability_7d: number | null
  covered_models: string[]
  timeline?: Array<{ status: string; latency_ms?: number | null; ts?: string }>
}

export interface ProxyRoutingRule {
  id: string
  name: string
  enabled: boolean
  matchIntent: 'default' | 'subagent' | 'compact' | 'fast' | 'model-alias'
  sourcePattern: string
  targetModel: string
  targetProviderId: string
  estimatedSavingsPct: number
}

export interface ProxyBudgetConfig {
  dailyWarnYuan: number
  dailyHardLimitYuan: number
  sessionHardLimitYuan: number
  hardStopAction: 'pause-confirm' | 'downgrade-lite' | 'warn-only'
  liteFallbackModel: string
}

export interface ProxyRequestLog {
  id: string
  ts: number
  sessionToken: string | null
  agentId: string
  requestedModel: string
  routedModel: string
  providerId: string
  statusCode: number
  ttftMs: number
  durationMs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  translatedProtocol?: string | null
  estimatedCostYuan: number
  routeReason: string
  errorHint?: string
}

export interface ProxyAnalytics {
  totalRequests: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalCostYuan: number
  daily: Array<{
    day: string
    requests: number
    inputTokens: number
    outputTokens: number
    costYuan: number
  }>
  byModel: Array<{
    model: string
    requests: number
    inputTokens: number
    outputTokens: number
    costYuan: number
  }>
  byAgent: Array<{
    agentId: string
    requests: number
    inputTokens: number
    outputTokens: number
    costYuan: number
  }>
}

export interface McpServerConfig {
  id: string
  slug: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command: string | null
  args: string[]
  env: Record<string, string>
  url: string | null
  headers: Record<string, string>
  enabled: boolean
  syncedAgents: string[]
  updatedAt: number
}

export interface McpTestResult {
  ok: boolean
  latencyMs: number
  transport: string
  tools: string[]
  message: string
}

export interface AppUpdateInfo {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  isPrerelease: boolean
  releaseUrl: string
  notes: string
  assetName: string | null
  assetUrl: string | null
  assetSizeBytes: number
  publishedAt: string | null
}

export interface ConfigBundleResult {
  exportedAt: string
  encryptedSecrets: boolean
  providersCount: number
  routingRulesCount: number
  mcpServersCount: number
  assetsCount: number
  workspacesCount: number
  bundleJson: string
}

export interface PausedSessionView {
  token: string
  agentId: string
  spendYuan: number
  effectiveLimitYuan: number
}

export interface ProxyStatus {
  running: boolean
  port: number
  baseUrl: string
  globalTakeoverEnabled: boolean
  todaySpendYuan: number
  todayRequests: number
  todaySavedYuan: number
  activeSessions: number
  budgetPaused: boolean
  todayBonusYuan?: number
  pausedSessions?: PausedSessionView[]
  takeoverWarnings?: string[]
}

export interface ConfigSnapshot {
  id: string
  agentId: string
  filePath: string
  createdAt: number
  reason: string
  contentPreview: string
}

export interface AgentProfile {
  id: string
  agentId: string
  name: string
  mode: 'official-oauth' | '66code' | 'byok'
  providerId: string | null
  apiKeyId: number | null
  model: string | null
  isolatedHomeDir: string | null
  active: boolean
  updatedAt: number
}

export interface WorkspaceProject {
  id: string
  name: string
  rootPath: string
  defaultBranch: string
  createdAt: number
}

export interface WorktreeInfo {
  path: string
  branch: string
  head: string
  isMain: boolean
  dirtyCount: number
}

export interface GitDiffFile {
  path: string
  status: 'M' | 'A' | 'D' | 'R' | '?'
  additions: number
  deletions: number
  patch: string
}

export interface PtySessionInfo {
  id: string
  title: string
  agentId: string
  projectPath: string
  worktreePath: string
  branch: string
  status: 'running' | 'needs-approval' | 'idle' | 'exited'
  proxySessionToken: string
  model: string | null
  startedAt: number
  exitCode: number | null
}

export interface ArchivedSessionSummary {
  uuid: string
  agentId: string
  externalSessionId: string
  projectPath: string
  branch: string | null
  title: string
  firstPrompt: string
  messageCount: number
  inputTokens: number
  outputTokens: number
  estimatedCostYuan: number
  createdAt: number
  updatedAt: number
  permanentlyArchived: boolean
  syncState: 'local_only' | 'pending' | 'synced' | 'conflict'
}

export interface ArchivedMessage {
  id: number
  sessionUuid: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  thinking: string | null
  toolName: string | null
  ts: number
}

export type AssetKind = 'skill' | 'role' | 'mcp' | 'rule'

export interface InstalledAsset {
  uuid: string
  kind: AssetKind
  slug: string
  name: string
  description: string
  version: string
  sourceType: 'plaza' | 'github' | 'local' | 'builtin'
  sourceUrl: string | null
  localPath: string
  contentHash: string
  syncedAgents: string[]
  securityVerdict: 'safe' | 'caution' | 'blocked'
  enabled: boolean
  updatedAt: number
  syncState: 'local_only' | 'pending' | 'synced' | 'conflict'
  restrictedTier?: string | null
  boundModel?: string | null
}

export interface SecurityFinding {
  ruleId: string
  severity: 'high' | 'medium' | 'low'
  category: 'secret-exfiltration' | 'dangerous-shell' | 'prompt-injection' | 'network-exfil' | 'obfuscation'
  message: string
  filePath: string
  line: number
  snippet: string
}

export interface SecurityScanReport {
  verdict: 'safe' | 'caution' | 'blocked'
  score: number
  scannedFiles: number
  findings: SecurityFinding[]
}

export interface PlazaItem {
  id: string
  slug: string
  kind: AssetKind
  subcategory?: string
  title: string
  summary: string
  descriptionMd: string
  authorName: string
  sourceType: 'seeded' | 'community' | 'official' | 'online'
  sourceBadge?: string
  sourceUrl: string
  r2BundleKey: string | null
  sha256: string | null
  securityVerdict: 'safe' | 'caution' | 'blocked'
  securityScore: number
  installCount: number
  likeCount: number
  avgRating: number
  ratingCount: number
  tags: string[]
  compatAgents: string[]
  featured: boolean
  installSpec: Record<string, unknown>
  createdAt: string
  updatedAt: string
  modelRestriction?: '66code-unlimited'
  allowedModels?: string[]
  restrictionReason?: string
  freshness?: 'fresh' | 'aging' | 'stale'
}

export interface PlazaSubcategory {
  id: string
  label: string
}

export interface PlazaCatalogResponse {
  items: PlazaItem[]
  live: boolean
  totalCount: number
  ecosystemTotal: number
  hasMore: boolean
  subcategories: PlazaSubcategory[]
}

export interface PlazaReview {
  id: string
  itemSlug: string
  userId: number
  username: string
  rating: number
  comment: string
  createdAt: string
}

export * from './unrestricted.js'
