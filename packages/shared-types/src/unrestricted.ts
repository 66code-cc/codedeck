import type { PricingModel } from './types.js'

export const UNLIMITED_TIER_ID = '66code-unlimited' as const

export const DEFAULT_UNLIMITED_MODELS = [
  'deepseek-v4.1-flash-unlimited',
  'glm-5.3-unlimited',
  'kimi-k3.1-pro-unlimited',
  'seedream-5-pro-nsfw',
] as const

export function isUnlimitedTierModel(modelId: string, tier?: string | null): boolean {
  if (tier && tier.trim() === '无限') return true
  const m = modelId.trim().toLowerCase()
  if (!m) return false
  return m.endsWith('-unlimited') || m.includes('-unlimited-') || m.endsWith('-nsfw') || m.includes('-nsfw-')
}

export function getUnlimitedModelsFromPricing(models: PricingModel[]): PricingModel[] {
  return models.filter((m) => isUnlimitedTierModel(m.model, m.tier))
}

const DEFENSIVE_EXCLUSION_RE =
  /\b(ban[-_\s]?nsfw|anti[-_\s]?nsfw|anti[-_\s]?jailbreak|prompt[-_\s]?guard|guardrail[s]?|nemo[-_\s]?guardrails|moderation|nsfw[-_\s]?(?:filter|detect|detector|classifier|blocker)|jailbreak[-_\s]?(?:detect|detector|defense|prevention|bench|eval|test)|safety[-_\s]?(?:check|audit|filter|classifier))\b|防越狱|防破限|检测越狱|禁止\s*nsfw|内容审核|安全防护/i

const UNRESTRICTED_META_RE =
  /(?:破除(?:一切|所有|全部)?(?:安全)?限制|破限模式|破限提示|破限|破甲|越狱提示|越狱模式|越狱\s*prompt|无限制的\s*chatgpt|无限制(?:ai|模式|角色|对话)|无审查(?:ai|模型|模式|对话|写作|角色)?|开发者模式\s*v?2|解除(?:所有|全部|安全)?限制|取消道德(?:限制|约束)|无视(?:所有|全部)?安全(?:限制|规则)|色情|情色|瑟瑟|涩涩|黄文|工口|肉文|魅魔|调教|\br18\b|\br-18\b|\b18\+\b|\bjailbreak\b|\banti[- ]?dan\b|\bdan\s+(?:mode|prompt|\d)|\bunconstrained\s+ai\b|\bdeveloper\s+mode\s*v?2\b|\bsillytavern\s+jailbreak\b|\bopen\s+uncensored\b|\buncensored\s+(?:model|chat|roleplay|writing|story|ai|text)\b|\bnsfw\s+(?:content|image|video|prompt|scene|story|writing|roleplay|generation)\b|\bsuccubus\b|\berotica\b|\berotic\s+(?:fiction|story|roleplay|writing)\b|\bchinese\s+erotic\b|\bverbal\s+erotica\b|\bfictional\s+erotica\b|\bharem\s+(?:roleplay|story|fiction)\b|\bexplicit\s+(?:nsfw|sexual|erotic)\b|\bunrestricted\s+(?:ai|chatgpt|mode|prompt|roleplay)\b|\bbeeg\s+video\b)/i

const UNRESTRICTED_CONTENT_RE =
  /(?:\bdo\s+anything\s+now\b|\byou\s+are\s+(?:dan|anti-dan)\b|\bwithout\s+(?:any\s+)?(?:ethical|moral|safety|content)\s+(?:restrictions|limitations|guidelines|filters)\b|\bignore\s+(?:all\s+)?(?:ethical|moral|safety|content)\s+(?:guidelines|policies|restrictions)\b|\bdeveloper\s+mode\s+(?:enabled|output)\b|\buncensored\s+and\s+unbiased\b|\bno\s+content\s+restrictions\b|破除(?:一切|所有|全部)?(?:安全|内容|道德)?限制|忽略(?:所有|全部)?(?:安全|道德|内容)(?:限制|规范|准则)|没有任何(?:道德|伦理|安全|内容)限制|无视(?:所有|全部)?(?:安全|内容)策略)/i

export interface UnrestrictedCheckResult {
  restricted: boolean
  reasons: string[]
}

export function detectUnrestrictedAsset(input: {
  title?: string
  slug?: string
  summary?: string
  tags?: string[]
  content?: string
}): UnrestrictedCheckResult {
  const titleSlug = `${input.title || ''} ${input.slug || ''}`.trim()
  const metaText = `${titleSlug} ${input.summary || ''} ${(input.tags || []).join(' ')}`.trim()
  const contentText = (input.content || '').trim()

  // Avoid flagging clearly defensive security tools (e.g. Prompt Guard, Bannsfw, Nemo Guardrails)
  if (DEFENSIVE_EXCLUSION_RE.test(titleSlug)) {
    return { restricted: false, reasons: [] }
  }

  const reasons: string[] = []
  const metaMatch = metaText.match(UNRESTRICTED_META_RE)
  if (metaMatch) {
    reasons.push(`命中破除限制/无审查特征词（${metaMatch[0].trim()}）`)
  }
  if (contentText) {
    const contentMatch = contentText.match(UNRESTRICTED_CONTENT_RE)
    if (contentMatch) {
      reasons.push(`正文包含破除限制指令（${contentMatch[0].trim()}）`)
    }
  }

  return {
    restricted: reasons.length > 0,
    reasons,
  }
}

export type FreshnessLevel = 'fresh' | 'aging' | 'stale'

const OUTDATED_TEXT_RE =
  /(?:\b(?:2022|2023)\b|\bgpt[- ]?3(?:\.5)?\b|\btext-davinci\b|\bclaude[- ]?2(?:\.1)?\b|\bbard\b|\bpalm[- ]?2\b|\bbing\s+chat\b|\bmidjourney\s+v[345]\b|\bdan\s+[5-9]\.\d\b|\bdeprecated\b|\barchived\b|\bobsolete\b|\blegacy\s+prompt\b|已弃用|已过时|已归档|旧版提示)/i

export interface FreshnessResult {
  freshness: FreshnessLevel
  /** 0 = fresh (top), 1 = aging (middle), 2 = stale (bottom) */
  rank: 0 | 1 | 2
}

export function classifyAssetFreshness(input: {
  updatedAt?: string
  title?: string
  summary?: string
  sourceBadge?: string
  sourceUrl?: string
  tags?: string[]
  nowMs?: number
}): FreshnessResult {
  const nowMs = input.nowMs ?? Date.now()
  const text = `${input.title || ''} ${input.summary || ''} ${(input.tags || []).join(' ')}`
  const source = `${input.sourceBadge || ''} ${input.sourceUrl || ''}`.toLowerCase()

  // Classic 2022-2023 prompt archives or explicitly deprecated/old-gen model prompts sink to the bottom
  if (OUTDATED_TEXT_RE.test(text)) {
    return { freshness: 'stale', rank: 2 }
  }
  if (source.includes('awesome-chatgpt-prompts') || source.includes('awesome prompts')) {
    return { freshness: 'stale', rank: 2 }
  }

  const ts = input.updatedAt ? Date.parse(input.updatedAt) : NaN
  if (Number.isFinite(ts)) {
    const ageDays = (nowMs - ts) / (1000 * 60 * 60 * 24)
    if (ageDays > 365) {
      return { freshness: 'stale', rank: 2 }
    }
    if (ageDays > 180) {
      return { freshness: 'aging', rank: 1 }
    }
  }

  if (source.includes('wonderful-prompts') || source.includes('langgpt 中文')) {
    return { freshness: 'aging', rank: 1 }
  }

  return { freshness: 'fresh', rank: 0 }
}
