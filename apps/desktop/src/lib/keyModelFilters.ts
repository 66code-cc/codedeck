import type { PricingModel } from '@codedeck/shared/types'

export type ModalityFilter = 'all' | 'token' | 'image' | 'video' | 'audio' | 'per_request'
export type PickerTier = 'default' | 'lite' | 'enterprise' | 'limited' | 'unlimited'
export type PickerTierFilter = 'all' | PickerTier
export type VendorId =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'deepseek'
  | 'xai'
  | 'zhipu'
  | 'kimi'
  | 'minimax'
  | 'qwen'
  | 'bytedance'
  | 'other'

export type ScenarioPresetId = 'enterprise' | 'coding' | 'ops' | 'design' | 'daily' | 'other'

export interface KeyScenarioPreset {
  readonly id: ScenarioPresetId
  readonly labelZh: string
  readonly labelEn: string
  readonly hintZh: string
  readonly hintEn: string
  readonly preferredModels: readonly string[]
  readonly fallbackPatterns: readonly RegExp[]
  readonly fallbackLimit: number
}

export const PICKER_TIERS: readonly PickerTierFilter[] = [
  'all',
  'default',
  'lite',
  'enterprise',
  'limited',
  'unlimited',
] as const

export const MODALITIES: readonly ModalityFilter[] = [
  'all',
  'token',
  'image',
  'video',
  'audio',
  'per_request',
] as const

export const VENDOR_LABELS: Record<VendorId, { zh: string; en: string }> = {
  openai: { zh: 'OpenAI', en: 'OpenAI' },
  anthropic: { zh: 'Anthropic', en: 'Anthropic' },
  google: { zh: 'Google', en: 'Google' },
  deepseek: { zh: 'DeepSeek', en: 'DeepSeek' },
  xai: { zh: 'xAI', en: 'xAI' },
  zhipu: { zh: '智谱', en: 'Zhipu' },
  kimi: { zh: 'Kimi', en: 'Kimi' },
  minimax: { zh: 'MiniMax', en: 'MiniMax' },
  qwen: { zh: '通义', en: 'Qwen' },
  bytedance: { zh: '字节', en: 'ByteDance' },
  other: { zh: '其他', en: 'Other' },
}

export const KEY_SCENARIO_PRESETS: readonly KeyScenarioPreset[] = [
  {
    id: 'enterprise',
    labelZh: '企业级',
    labelEn: 'Enterprise',
    hintZh: '高 SLA 通道',
    hintEn: 'High-SLA enterprise',
    preferredModels: [
      'claude-opus-5-5-ent',
      'claude-sonnet-5-5-ent',
      'claude-opus-4-6-ent',
      'claude-haiku-5-5-ent',
      'gpt-6.3-astra-ent',
      'gpt-6.2-sol-ent',
      'gpt-6.2-astra-ent',
      'codex-auto-review-ent',
      'deepseek-v4.1-flash-ent',
      'deepseek-v4-pro-ent',
      'glm-5.3-ent',
      'kimi-k3.1-pro-ent',
    ],
    fallbackPatterns: [/-ent$/i, /企业/],
    fallbackLimit: 12,
  },
  {
    id: 'coding',
    labelZh: '编程',
    labelEn: 'Coding',
    hintZh: '旗舰代码与架构',
    hintEn: 'Flagship coding',
    preferredModels: [
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-opus-4-6',
      'gpt-6.3-astra',
      'gpt-6.2-sol',
      'gpt-6.1-sol',
      'codex-auto-review',
      'deepseek-v4.1-flash-ent',
      'deepseek-v4-pro-ent',
      'gemini-4-hydrogen',
      'glm-5.3',
      'kimi-k3.1-pro',
    ],
    fallbackPatterns: [
      /^claude-(opus|sonnet)/i,
      /codex/i,
      /^gpt-(5|6).*(sol|astra)/i,
      /^deepseek-v4/i,
      /^gemini-.*(hydrogen|pro)/i,
      /^glm-5/i,
      /^kimi-k3/i,
    ],
    fallbackLimit: 8,
  },
  {
    id: 'ops',
    labelZh: '运维',
    labelEn: 'Ops',
    hintZh: '低延迟高性价比',
    hintEn: 'Fast & low-cost',
    preferredModels: [
      'deepseek-v4.1-flash-lite',
      'DeepSeek-V4.1-Flash',
      'gpt-6.2-sol-lite',
      'claude-sonnet-5-5-lite',
      'claude-sonnet-5-轻享',
      'claude-haiku-5-5',
      'gemini-3.8-flash',
      'glm-5.3-flash-lite',
      'kimi-k3.1-pro-lite',
    ],
    fallbackPatterns: [/deepseek.*flash/i, /claude-haiku/i, /(flash|mini|low|-lite$|轻享)/i],
    fallbackLimit: 7,
  },
  {
    id: 'design',
    labelZh: '设计',
    labelEn: 'Design',
    hintZh: '生图视频多模态',
    hintEn: 'Image & video',
    preferredModels: [
      'gpt-image-2.6-lite',
      'gpt-image-2.5-lite',
      'gpt-image-2.5-轻享',
      'nano-banana-3',
      'nano-banana-pro',
      'seedream-5.5',
      'grok-imagine-image-2.0',
      'seedance2.5-720-promo2',
      'minimax-h3-768p',
      'claude-opus-5-5',
      'gemini-4-hydrogen',
    ],
    fallbackPatterns: [/gpt-image/i, /nano-banana/i, /seedream/i, /grok-imagine/i, /seedance/i, /minimax-h3/i],
    fallbackLimit: 10,
  },
  {
    id: 'daily',
    labelZh: '日常',
    labelEn: 'Daily',
    hintZh: '轻享高频主力',
    hintEn: 'Everyday value',
    preferredModels: [
      'gpt-6.3-astra-lite',
      'gpt-6.2-sol-lite',
      'claude-sonnet-5-5-lite',
      'claude-sonnet-5-轻享',
      'deepseek-v4.1-flash-lite',
      'gemini-3.8-flash',
      'glm-5.3-lite',
      'kimi-k3.1-pro-lite',
      'gpt-image-2.6-lite',
    ],
    fallbackPatterns: [/(-lite|轻享)$/i, /(flash|sonnet|sol|hydrogen)/i],
    fallbackLimit: 8,
  },
  {
    id: 'other',
    labelZh: '创作',
    labelEn: 'Creative',
    hintZh: '长文与泛娱乐',
    hintEn: 'Writing & RP',
    preferredModels: [
      'claude-opus-4-6',
      'claude-opus-5-5',
      'claude-fable-5-2',
      'grok-4.7',
      'gemini-4-hydrogen',
      'deepseek-v4-pro-lite',
      'nano-banana-3',
    ],
    fallbackPatterns: [/claude-(fable|opus)/i, /^grok-/i, /deepseek-v4-pro/i, /seedream/i],
    fallbackLimit: 8,
  },
] as const

export function inferModelVendor(model: string, platform?: string): VendorId {
  const m = model.toLowerCase()
  const p = (platform || '').toLowerCase()
  if (m.startsWith('claude') || p.includes('anthropic')) return 'anthropic'
  if (m.startsWith('gpt') || m.startsWith('codex') || /^o[134](-|$)/.test(m) || p.includes('openai')) return 'openai'
  if (m.startsWith('gemini') || m.includes('nano-banana') || p.includes('gemini') || p.includes('google')) return 'google'
  if (m.startsWith('deepseek') || p.includes('deepseek')) return 'deepseek'
  if (m.startsWith('grok') || p.includes('xai')) return 'xai'
  if (m.startsWith('glm') || p.includes('zhipu')) return 'zhipu'
  if (m.startsWith('kimi') || m.startsWith('moonshot')) return 'kimi'
  if (m.startsWith('minimax') || m.startsWith('h3-')) return 'minimax'
  if (m.startsWith('qwen') || p.includes('qwen')) return 'qwen'
  if (m.includes('seedream') || m.includes('seedance') || m.includes('doubao')) return 'bytedance'
  return 'other'
}

export function inferModelModality(model: PricingModel): Exclude<ModalityFilter, 'all'> {
  const id = model.model.toLowerCase()
  if (id.includes('seedance') || id.includes('video') || id.includes('veo') || id.includes('kling') || id.includes('sora') || id.includes('minimax-h3')) {
    return 'video'
  }
  if (id.includes('image') || id.includes('banana') || id.includes('seedream') || id.includes('flux') || id.includes('midjourney')) {
    return 'image'
  }
  if (id.includes('tts') || id.includes('whisper') || id.includes('audio') || id.includes('speech')) {
    return 'audio'
  }
  if (model.per_request_price != null && model.input_price == null && model.output_price == null) {
    return 'per_request'
  }
  return 'token'
}

export function inferModelTier(model: PricingModel): PickerTier {
  const id = model.model.toLowerCase()
  const g = ((model as unknown as { group_name?: string; group?: string }).group_name ||
    (model as unknown as { group?: string }).group ||
    '').toLowerCase()
  if (id.includes('无限') || id.includes('unlimited') || g.includes('无限')) return 'unlimited'
  if (id.endsWith('-ent') || id.includes('企业') || g.includes('企业')) return 'enterprise'
  if (id.endsWith('-lite') || id.includes('轻享') || g.includes('轻享')) return 'lite'
  if (id.includes('promo') || id.includes('限时') || id.includes('limited') || g.includes('限时')) return 'limited'
  return 'default'
}

export function matchPresetModels(
  preset: KeyScenarioPreset,
  catalog: readonly PricingModel[],
): string[] {
  if (catalog.length === 0) return []
  const byExactLower = new Map<string, string>()
  const byStrippedLower = new Map<string, string>()
  for (const row of catalog) {
    const exact = row.model.trim().toLowerCase()
    if (!byExactLower.has(exact)) byExactLower.set(exact, row.model)
    const stripped = exact.replace(/-默认$/, '')
    if (!byStrippedLower.has(stripped)) byStrippedLower.set(stripped, row.model)
  }

  const matched: string[] = []
  const seen = new Set<string>()
  const push = (id: string | undefined) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    matched.push(id)
  }

  for (const candidate of preset.preferredModels) {
    const low = candidate.trim().toLowerCase()
    const exact = byExactLower.get(low)
    if (exact) {
      push(exact)
      continue
    }
    const strippedMatch = byStrippedLower.get(low.replace(/-默认$/, ''))
    if (strippedMatch) push(strippedMatch)
  }

  if (matched.length < 3) {
    for (const pattern of preset.fallbackPatterns) {
      if (matched.length >= preset.fallbackLimit) break
      const found = catalog.find((row) => !seen.has(row.model) && pattern.test(row.model))
      if (found) push(found.model)
    }
  }
  return matched
}
