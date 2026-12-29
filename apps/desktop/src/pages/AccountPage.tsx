import React, { useEffect, useMemo, useState } from 'react'
import {
  KeyRound,
  Plus,
  Copy,
  Trash2,
  CreditCard,
  LogOut,
  ExternalLink,
  CheckCircle2,
  Globe,
  RefreshCw,
  X,
  SlidersHorizontal,
  Radar,
  Check,
  Search,
  Sparkles,
  Layers,
  Loader2,
  Pencil,
  ShieldCheck,
  Image as ImageIcon,
  Mic,
} from 'lucide-react'
import {
  inferOfficialSpecLocal,
  ipc,
  type AuthState,
  type ModelCatalogEntry,
  type ProbedModelInfo,
  type SixSixCodeGroup,
} from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import { KeyModelCatalogModal, makeDefaultCatalogEntry } from '@/components/KeyModelCatalogModal'
import { KeyModelFilterPicker } from '@/components/KeyModelFilterPicker'
import type {
  PricingModel,
  ProviderConfig,
  SixSixCodeApiKey,
} from '@codedeck/shared/types'

interface AccountPageProps {
  auth: AuthState | null
  providers: ProviderConfig[]
  activeProviderId: string
  onOpenLogin: () => void
  onOpenRecharge: () => void
  onSelectActiveProvider: (providerId: string) => Promise<void>
  onRefreshAuth: () => Promise<void>
  onRefreshProviders: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const BYOK_CONTEXT_PRESETS = [
  { label: '128K', value: 128_000 },
  { label: '200K', value: 200_000 },
  { label: '272K', value: 272_000 },
  { label: '400K', value: 400_000 },
  { label: '1M', value: 1_048_576 },
]

const BYOK_REASONING_PRESETS: Array<{ id: string; zh: string; en: string }> = [
  { id: 'none', zh: '关闭', en: 'Off' },
  { id: 'low', zh: '低', en: 'Low' },
  { id: 'medium', zh: '中', en: 'Med' },
  { id: 'high', zh: '高', en: 'High' },
  { id: 'xhigh', zh: '超高', en: 'XHigh' },
  { id: 'max', zh: '极限', en: 'Max' },
]

function formatCtxShort(ctx: number): string {
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(ctx % 1_000_000 === 0 ? 0 : 1)}M`
  return `${Math.round(ctx / 1000)}K`
}

export const AccountPage: React.FC<AccountPageProps> = ({
  auth,
  providers,
  activeProviderId,
  onOpenLogin,
  onOpenRecharge,
  onSelectActiveProvider,
  onRefreshAuth,
  onRefreshProviders,
  onToast,
}) => {
  const { locale, pick } = useI18n()
  const [subTab, setSubTab] = useState<'keys' | 'pricing'>('keys')
  const [keys, setKeys] = useState<SixSixCodeApiKey[]>([])
  const [groups, setGroups] = useState<SixSixCodeGroup[]>([])
  const [pricing, setPricing] = useState<PricingModel[]>([])
  const [priceSearch, setPriceSearch] = useState('')
  const [usageDash, setUsageDash] = useState<Record<string, unknown> | null>(null)
  const [customCatalogCounts, setCustomCatalogCounts] = useState<Record<string, number>>({})

  // Create / Edit 66code Key modal (web-parity 3-scope + 4-way filter picker)
  const [keyModalOpen, setKeyModalOpen] = useState(false)
  const [editingKey, setEditingKey] = useState<SixSixCodeApiKey | null>(null)
  const [keyNameInput, setKeyNameInput] = useState('')
  const [keyQuotaInput, setKeyQuotaInput] = useState('')
  const [keyScopeMode, setKeyScopeMode] = useState<'default' | 'all' | 'custom'>('default')
  const [keyAllowedModels, setKeyAllowedModels] = useState<string[]>([])
  const [keySaving, setKeySaving] = useState(false)
  const [createdKeyReveal, setCreatedKeyReveal] = useState<string | null>(null)

  // Key Model Capability Catalog Modal (Probe + Official Defaults / Context / Reasoning / Image & Audio)
  const [catalogTarget, setCatalogTarget] = useState<{
    scopeId: string
    providerId?: string
    keyId?: number
    title: string
    baseUrl?: string
    apiKey?: string
    apiFormat?: string
  } | null>(() => {
    if (
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('openCatalog') === '1'
    ) {
      return {
        scopeId: '66code-official',
        providerId: '66code-official',
        title: '66code (主力直连)',
        baseUrl: 'https://api.66code.cc',
      }
    }
    return null
  })

  // Add / Edit Custom Key (BYOK) modal with live probed model list + inline simple config
  const [byokModal, setByokModal] = useState(false)
  const [editingByokId, setEditingByokId] = useState<string | null>(null)
  const [byokName, setByokName] = useState('')
  const [byokKind, setByokKind] = useState('openai')
  const [byokApiFormat, setByokApiFormat] = useState<
    'auto' | 'openai-chat' | 'anthropic' | 'openai-responses'
  >('auto')
  const [byokUrl, setByokUrl] = useState('')
  const [byokKey, setByokKey] = useState('')
  const [byokProbing, setByokProbing] = useState(false)
  const [byokProbedModels, setByokProbedModels] = useState<ProbedModelInfo[]>([])
  const [byokProbeSearch, setByokProbeSearch] = useState('')
  const [byokCatalogEntries, setByokCatalogEntries] = useState<ModelCatalogEntry[]>([])
  const [byokManualModel, setByokManualModel] = useState('')
  const [byokSaving, setByokSaving] = useState(false)

  const customProviders = useMemo(
    () => providers.filter((p) => !p.isBuiltin66code),
    [providers],
  )

  const loadAccountData = async () => {
    const p = await ipc.get66codePricing()
    setPricing(p)
    if (auth?.loggedIn) {
      const [k, u, g] = await Promise.all([
        ipc.list66codeKeys(),
        ipc.get66codeUsageDashboard(),
        ipc.list66codeGroups().catch(() => [] as SixSixCodeGroup[]),
      ])
      setKeys(k)
      setUsageDash(u)
      setGroups(g)
    } else {
      setKeys([])
      setUsageDash(null)
      setGroups([])
    }
  }

  useEffect(() => {
    void loadAccountData()
  }, [auth?.loggedIn])

  useEffect(() => {
    let cancelled = false
    void Promise.all(
      customProviders.map(async (cp) => {
        try {
          const list = await ipc.getModelCatalog(cp.id)
          return [cp.id, list.length] as const
        } catch {
          return [cp.id, 0] as const
        }
      }),
    ).then((pairs) => {
      if (!cancelled) {
        setCustomCatalogCounts(Object.fromEntries(pairs))
      }
    })
    return () => {
      cancelled = true
    }
  }, [customProviders])

  // Exact parity with 66code web console (`keyModelPresets.ts`):
  // - `defaultGroupId` prefers 常用组/常用 (never blindly picking an arbitrary pool)
  // - `fullGroupId` prefers 全量组/全量 (prevents assigning keys to single-vendor pools like pool-deepseek-unlimited!)
  const defaultGroupId =
    groups.find(
      (g) =>
        g.subscription_type !== 'subscription' &&
        (g.name.includes('常用组') || g.name.includes('常用')),
    )?.id ??
    groups.find((g) => g.is_default && g.subscription_type !== 'subscription')?.id ??
    groups.find((g) => g.subscription_type !== 'subscription')?.id
  const fullGroupId =
    groups.find(
      (g) =>
        g.subscription_type !== 'subscription' &&
        (g.name.includes('全量组') || g.name.includes('全量')),
    )?.id ?? defaultGroupId
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])

  const openCreateKeyModal = () => {
    setEditingKey(null)
    setKeyNameInput('')
    setKeyQuotaInput('')
    setKeyScopeMode('default')
    setKeyAllowedModels([])
    setKeyModalOpen(true)
  }

  const openEditKeyModal = (k: SixSixCodeApiKey) => {
    setEditingKey(k)
    setKeyNameInput(k.name)
    setKeyQuotaInput(k.quota > 0 ? String(k.quota) : '')
    const existingModels = k.allowed_models || []
    if (existingModels.length > 0) {
      setKeyScopeMode('custom')
      setKeyAllowedModels([...existingModels])
    } else if (
      fullGroupId &&
      defaultGroupId &&
      k.group_id === fullGroupId &&
      fullGroupId !== defaultGroupId
    ) {
      setKeyScopeMode('all')
      setKeyAllowedModels([])
    } else {
      setKeyScopeMode('default')
      setKeyAllowedModels([])
    }
    setKeyModalOpen(true)
  }

  const handleSaveKeyModal = async () => {
    if (!keyNameInput.trim()) {
      onToast(pick('请输入 API Key 名称', 'Please enter an API key name'), 'error')
      return
    }
    if (keyScopeMode === 'custom' && keyAllowedModels.length === 0) {
      onToast(
        pick('自选模型模式下请至少勾选 1 个可用模型', 'Select at least 1 model in Custom mode'),
        'error',
      )
      return
    }
    const targetGroupId = keyScopeMode === 'default' ? defaultGroupId : fullGroupId
    const quotaNum = keyQuotaInput.trim() ? Number(keyQuotaInput) : 0
    setKeySaving(true)
    try {
      if (editingKey) {
        await ipc.update66codeKey({
          keyId: editingKey.id,
          name: keyNameInput.trim(),
          groupId: targetGroupId,
          quota: Number.isFinite(quotaNum) ? quotaNum : 0,
          allowedModels: keyScopeMode === 'custom' ? keyAllowedModels : [],
        })
        setKeyModalOpen(false)
        setEditingKey(null)
        setKeys(await ipc.list66codeKeys())
        onToast(
          pick('API Key 名称与可用模型权限已更新', 'API key name & allowed models updated'),
          'success',
        )
      } else {
        const created = await ipc.create66codeKey({
          name: keyNameInput.trim(),
          groupId: targetGroupId,
          quota: quotaNum > 0 ? quotaNum : undefined,
          allowedModels: keyScopeMode === 'custom' ? keyAllowedModels : undefined,
        })
        setKeyModalOpen(false)
        setCreatedKeyReveal(created.key)
        await ipc.selectActive66codeKey(created.id, created.key)
        setKeys(await ipc.list66codeKeys())
        await Promise.all([onRefreshAuth(), onRefreshProviders()])
        await onSelectActiveProvider('66code-official')
        onToast(
          pick('API Key 创建成功并已设为当前激活 Key', 'API key created and set active'),
          'success',
        )
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setKeySaving(false)
    }
  }

  // ---- Custom BYOK Modal Helpers ----
  const openNewByokModal = () => {
    setEditingByokId(null)
    setByokName('')
    setByokKind('openai')
    setByokApiFormat('auto')
    setByokUrl('')
    setByokKey('')
    setByokProbedModels([])
    setByokProbeSearch('')
    setByokCatalogEntries([])
    setByokManualModel('')
    setByokModal(true)
  }

  const openEditByokModal = async (p: ProviderConfig) => {
    setEditingByokId(p.id)
    setByokName(p.name)
    setByokKind(p.kind)
    setByokApiFormat(
      (p.apiFormat as 'auto' | 'openai-chat' | 'anthropic' | 'openai-responses') || 'auto',
    )
    setByokUrl(p.baseUrl)
    setByokKey('')
    setByokProbedModels([])
    setByokProbeSearch('')
    setByokManualModel('')
    try {
      const existingCatalog = await ipc.getModelCatalog(p.id)
      setByokCatalogEntries(
        existingCatalog.map((e) => ({
          ...e,
          followOfficialDefaults: e.followOfficialDefaults ?? true,
        })),
      )
    } catch {
      setByokCatalogEntries([])
    }
    setByokModal(true)
  }

  const handleProbeByok = async () => {
    if (!byokUrl.trim()) {
      onToast(pick('请先填写接口地址（Base URL）', 'Please enter Base URL first'), 'error')
      return
    }
    if (!byokKey.trim() && !editingByokId) {
      onToast(pick('请先填写 API Key 再探测模型', 'Please enter API Key first'), 'error')
      return
    }
    setByokProbing(true)
    try {
      const list = await ipc.probeProviderModels({
        providerId: editingByokId || undefined,
        baseUrl: byokUrl.trim(),
        apiKey: byokKey.trim() || undefined,
        apiFormat: byokApiFormat,
      })
      setByokProbedModels(list)
      if (list.length === 0) {
        onToast(pick('探测成功但未返回可用模型', 'Probe returned 0 models'), 'info')
      } else {
        onToast(
          pick(
            `已探测到 ${list.length} 个可用模型，请在下方直接勾选配置`,
            `Probed ${list.length} models. Select models below to configure.`,
          ),
          'success',
        )
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setByokProbing(false)
    }
  }

  const toggleByokProbedModel = (pm: ProbedModelInfo) => {
    setByokCatalogEntries((prev) => {
      if (prev.some((e) => e.model === pm.id)) {
        const next = prev.filter((e) => e.model !== pm.id)
        if (next.length > 0 && !next.some((e) => e.isDefault)) {
          next[0] = { ...next[0], isDefault: true }
        }
        return next
      }
      return [...prev, makeDefaultCatalogEntry(pm.id, pm, prev.length === 0)]
    })
  }

  const updateByokEntry = (modelId: string, patch: Partial<ModelCatalogEntry>) => {
    setByokCatalogEntries((prev) =>
      prev.map((item) => {
        if (item.model !== modelId) return item
        const next = { ...item, ...patch }
        if (patch.followOfficialDefaults === true) {
          const spec = inferOfficialSpecLocal(item.model)
          next.contextWindow = spec.contextWindow
          next.reasoningLevels = [...spec.reasoningLevels]
          next.defaultReasoningLevel = spec.defaultReasoningLevel
          next.imageInput = spec.imageInput
          next.audioInput = spec.audioInput
        }
        return next
      }),
    )
  }

  const handleAddByokManualModel = () => {
    const id = byokManualModel.trim()
    if (!id) return
    if (byokCatalogEntries.some((e) => e.model === id)) return
    setByokCatalogEntries((prev) => [
      ...prev,
      makeDefaultCatalogEntry(id, undefined, prev.length === 0),
    ])
    setByokManualModel('')
  }

  const handleSaveByok = async () => {
    if (!byokName.trim() || !byokUrl.trim()) {
      onToast(pick('请填写名称和接口地址', 'Please fill in name and Base URL'), 'error')
      return
    }
    if (!editingByokId && !byokKey.trim()) {
      onToast(pick('请填写 API Key', 'Please enter an API Key'), 'error')
      return
    }
    setByokSaving(true)
    try {
      const id =
        editingByokId ||
        `byok-${byokName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'custom'}-${Date.now().toString(36)}`
      await ipc.saveProvider({
        id,
        name: byokName.trim(),
        kind: byokKind,
        apiFormat: byokApiFormat,
        baseUrl: byokUrl.trim(),
        apiKey: byokKey.trim() || undefined,
        priority: providers.length + 1,
      })
      if (byokCatalogEntries.length > 0 || editingByokId) {
        await ipc.saveModelCatalog(id, byokCatalogEntries)
      }
      await onRefreshProviders()
      setByokModal(false)
      onToast(
        editingByokId
          ? pick('自定义 Key 配置已更新', 'Custom API key updated')
          : pick('已添加自定义 Key（密钥已安全存入本机钥匙串）', 'Custom API key added securely'),
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setByokSaving(false)
    }
  }

  const filteredByokProbed = useMemo(() => {
    const q = byokProbeSearch.trim().toLowerCase()
    if (!q) return byokProbedModels
    return byokProbedModels.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.ownedBy || '').toLowerCase().includes(q),
    )
  }, [byokProbedModels, byokProbeSearch])

  const filteredPricing = pricing.filter(
    (m) =>
      !priceSearch.trim() ||
      m.model.toLowerCase().includes(priceSearch.toLowerCase()) ||
      m.platform.toLowerCase().includes(priceSearch.toLowerCase()),
  )

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1220px] mx-auto flex flex-col gap-5">
        {/* Top Account & Balance Banner (with integrated Recharge / Redeem button!) */}
        <div className="surface-card p-5 flex flex-wrap items-center justify-between gap-4">
          {auth?.loggedIn && auth.user ? (
            <>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h1 className="text-[20px] font-semibold tracking-tight text-fg">
                    {auth.user.username || auth.user.email}
                  </h1>
                  <span
                    className="badge-pill"
                    style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                  >
                    {pick('66code 已登录', '66code Signed In')}
                  </span>
                  {usageDash && typeof usageDash.today_cost === 'number' && (
                    <span
                      className="badge-pill font-mono num"
                      style={{ background: 'var(--bg-3)', color: 'var(--text-secondary)' }}
                    >
                      {pick('今日云端消耗', 'Cloud Today')} ¥{Number(usageDash.today_cost).toFixed(2)}
                    </span>
                  )}
                </div>
                <div className="text-[12.5px] text-fg-secondary mt-2 flex flex-wrap items-center gap-3.5">
                  <span>{auth.user.email}</span>
                  <span className="num font-mono inline-flex items-center gap-2">
                    <span>
                      {pick('余额：', 'Balance: ')}
                      <strong className="text-fg text-[15px]">
                        ¥{Number(auth.user.balance || 0).toFixed(2)}
                      </strong>
                      <span className="text-fg-tertiary ml-1">
                        {pick('（¥1 = $1 站内额度）', '(¥1 = $1 credit)')}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={onOpenRecharge}
                      className="btn-primary !h-7 !px-2.5 text-[12px]"
                    >
                      <CreditCard size={12} />
                      <span>{pick('充值 / 兑换码', 'Top Up / Redeem')}</span>
                    </button>
                  </span>
                  <span className="num font-mono text-fg-tertiary">
                    {pick('并发上限：', 'Concurrency: ')}
                    {auth.user.concurrency}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void ipc.openExternal(`${auth.webBase}/studio`)}
                  className="btn-secondary !h-8 text-[12px]"
                >
                  <ExternalLink size={13} />
                  <span>{pick('网页控制台', 'Web Console')}</span>
                </button>
                <button
                  onClick={() => void ipc.openExternal(`${auth.webBase}/tickets`)}
                  className="btn-ghost !h-8 text-[12px]"
                >
                  <span>{pick('工单与返佣', 'Tickets')}</span>
                </button>
                <button
                  onClick={async () => {
                    await ipc.logout66code()
                    await Promise.all([onRefreshAuth(), onRefreshProviders()])
                    onToast(
                      pick('已退出 66code 账号并解绑旧密钥', 'Signed out of 66code'),
                      'info',
                    )
                  }}
                  className="btn-ghost !h-8 text-[12px]"
                  style={{ color: 'var(--danger-text)' }}
                >
                  <LogOut size={13} />
                  <span>{pick('退出', 'Sign Out')}</span>
                </button>
              </div>
            </>
          ) : (
            <div className="w-full flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-[18px] font-semibold text-fg">
                  {pick('当前未登录 66code', 'Not signed in to 66code')}
                </h1>
                <p className="text-[12.5px] text-fg-secondary mt-0.5">
                  {pick(
                    '登录后可管理云端 Key 与余额充值，或在下方直接使用你的自定义 API Key。',
                    'Sign in to manage 66code keys & balance, or use your custom BYOK API keys below.',
                  )}
                </p>
              </div>
              <button onClick={onOpenLogin} className="btn-primary">
                <span>{pick('前往登录页面', 'Sign In')}</span>
              </button>
            </div>
          )}
        </div>

        {/* Clean 2-Tab Navigation: API Keys + Model Pricing */}
        <div
          className="flex flex-wrap items-center gap-1 p-1 rounded-[9px] w-fit"
          style={{ background: 'var(--bg-2)' }}
        >
          {(
            [
              ['keys', pick('API Keys', 'API Keys'), KeyRound],
              ['pricing', pick(`模型价目 (${pricing.length})`, `Model Pricing (${pricing.length})`), Globe],
            ] as const
          ).map(([id, lbl, Icon]) => (
            <button
              key={id}
              onClick={() => setSubTab(id)}
              className="flex items-center gap-1.5 px-3.5 h-8 rounded-[6px] text-[12.5px] font-medium cursor-pointer"
              style={{
                background: subTab === id ? 'var(--select-bg)' : 'transparent',
                color: subTab === id ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              <Icon size={13} />
              <span>{lbl}</span>
            </button>
          ))}
        </div>

        {/* Tab 1: Unified API Keys (Group 1: 66code Official on top, Group 2: Custom BYOK below) */}
        {subTab === 'keys' && (
          <div className="flex flex-col gap-5">
            {/* Group 1: 66code Official Keys (Default Group) */}
            <div className="surface-card overflow-hidden">
              <div
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-2"
                style={{ borderBottom: '1px solid var(--border-subtle)' }}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-fg">
                    {pick('66code 官方 Keys', '66code Official Keys')}
                  </span>
                  <span
                    className="badge-pill"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                  >
                    {pick('默认分组', 'Default')}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      const activeKey =
                        keys.find((k) => k.id === auth?.selectedKeyId) || keys[0] || null
                      setCatalogTarget({
                        scopeId: activeKey ? `66code-key:${activeKey.id}` : '66code-official',
                        providerId: '66code-official',
                        keyId: activeKey?.id,
                        title: activeKey
                          ? `66code · ${activeKey.name}`
                          : pick('66code 官方直连', '66code Official'),
                        baseUrl: auth?.apiBase || 'https://api.66code.cc',
                        apiKey: activeKey?.key,
                      })
                    }}
                    className="btn-secondary !h-8 text-[12px]"
                  >
                    <Radar size={12} />
                    <span>{pick('探测与模型能力', 'Probe & Capabilities')}</span>
                  </button>
                  <button
                    onClick={() => void loadAccountData()}
                    className="btn-ghost !h-8 text-[12px]"
                    title={pick('刷新', 'Refresh')}
                  >
                    <RefreshCw size={12} />
                  </button>
                  <button
                    onClick={openCreateKeyModal}
                    disabled={!auth?.loggedIn}
                    className="btn-primary !h-8 text-[12px]"
                  >
                    <Plus size={13} />
                    <span>{pick('新建 Key', 'New Key')}</span>
                  </button>
                </div>
              </div>
              <div>
                {keys.map((k, idx) => {
                  const isActive =
                    activeProviderId === '66code-official' && auth?.selectedKeyId === k.id
                  const allowedCount = k.allowed_models?.length ?? 0
                  const keyGroup = k.group_id ? groupById.get(k.group_id) : undefined
                  const isSubGroup = keyGroup?.subscription_type === 'subscription'
                  const isUnexpectedPool =
                    Boolean(keyGroup && !isSubGroup) &&
                    Boolean(defaultGroupId || fullGroupId) &&
                    k.group_id !== defaultGroupId &&
                    k.group_id !== fullGroupId
                  return (
                    <div
                      key={k.id}
                      className="p-4 flex flex-wrap items-center justify-between gap-3"
                      style={idx > 0 ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[14px] font-medium text-fg">{k.name}</span>
                          {isActive && (
                            <span
                              className="badge-pill"
                              style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                            >
                              <CheckCircle2 size={10} />
                              {pick('当前激活', 'Active')}
                            </span>
                          )}
                          <span
                            className="badge-pill font-mono num"
                            style={{ background: 'var(--bg-3)', color: 'var(--text-secondary)' }}
                          >
                            {allowedCount > 0
                              ? pick(`自选 ${allowedCount} 个模型`, `${allowedCount} Custom Models`)
                              : keyGroup?.name || pick('分组默认模型', 'Group Default Models')}
                          </span>
                          {isUnexpectedPool && fullGroupId && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await ipc.update66codeKey({
                                    keyId: k.id,
                                    name: k.name,
                                    groupId: fullGroupId,
                                    quota: k.quota > 0 ? k.quota : 0,
                                    allowedModels: k.allowed_models || [],
                                  })
                                  setKeys(await ipc.list66codeKeys())
                                  onToast(
                                    pick(
                                      `已将「${k.name}」切回全量组，重新点「一键启动」即可生效`,
                                      `Rebound "${k.name}" to the full group. Re-launch your tool to sync.`,
                                    ),
                                    'success',
                                  )
                                } catch (err) {
                                  onToast(String(err), 'error')
                                }
                              }}
                              className="badge-pill cursor-pointer transition-opacity hover:opacity-85"
                              style={{
                                background: 'var(--warning-soft)',
                                color: 'var(--warning-text)',
                                border: '1px solid var(--warning)',
                              }}
                              title={pick(
                                `当前误绑在单池分组「${keyGroup?.name}」，点击一键切回 66code-全量组`,
                                `Key is bound to pool "${keyGroup?.name}". Click to rebind to the full group.`,
                              )}
                            >
                              {pick(`单池 ${keyGroup?.name} · 点击一键修复`, `Pool: ${keyGroup?.name} · Click to Fix`)}
                            </button>
                          )}
                        </div>
                        <div className="font-mono num text-[12px] text-fg-tertiary mt-1 flex flex-wrap gap-4">
                          <span>
                            {k.key.slice(0, 10)}••••{k.key.slice(-4)}
                          </span>
                          <span>
                            {pick('已用', 'Used')} ¥{k.quota_used.toFixed(2)}
                            {k.quota > 0
                              ? ` / ¥${k.quota}`
                              : pick('（不限额）', ' (Unlimited)')}
                          </span>
                          {k.rate_limit_5h > 0 && (
                            <span>
                              5h: ¥{k.usage_5h.toFixed(2)}/¥{k.rate_limit_5h}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {!isActive && (
                          <button
                            onClick={async () => {
                              await ipc.selectActive66codeKey(k.id, k.key)
                              await onRefreshAuth()
                              await onRefreshProviders()
                              await onSelectActiveProvider('66code-official')
                              onToast(
                                pick(
                                  `已激活 66code Key「${k.name}」并同步到本地代理`,
                                  `Activated 66code key "${k.name}"`,
                                ),
                                'success',
                              )
                            }}
                            className="btn-primary !h-8 text-[12px]"
                          >
                            {pick('设为激活', 'Set Active')}
                          </button>
                        )}
                        <button
                          onClick={() => openEditKeyModal(k)}
                          className="btn-secondary !h-8 text-[12px]"
                        >
                          <SlidersHorizontal size={12} />
                          <span>{pick('可用模型', 'Models')}</span>
                        </button>
                        <button
                          onClick={() =>
                            setCatalogTarget({
                              scopeId: `66code-key:${k.id}`,
                              providerId: '66code-official',
                              keyId: k.id,
                              title: `66code · ${k.name}`,
                              baseUrl: auth?.apiBase || 'https://api.66code.cc',
                              apiKey: k.key,
                            })
                          }
                          className="btn-secondary !h-8 text-[12px]"
                          title={pick(
                            '探测可用模型并配置上下文、推理深度与多模态输入',
                            'Probe models and configure context, reasoning & modalities',
                          )}
                        >
                          <Radar size={12} />
                          <span>{pick('探测/能力', 'Probe / Specs')}</span>
                        </button>
                        <button
                          onClick={async () => {
                            await navigator.clipboard.writeText(k.key)
                            onToast(
                              pick('API 密钥已复制到剪贴板', 'API key copied to clipboard'),
                              'info',
                            )
                          }}
                          className="btn-secondary !h-8 text-[12px]"
                        >
                          <Copy size={12} />
                          <span>{pick('复制密钥', 'Copy Key')}</span>
                        </button>
                        <button
                          onClick={async () => {
                            await ipc.delete66codeKey(k.id)
                            setKeys(await ipc.list66codeKeys())
                            await Promise.all([onRefreshAuth(), onRefreshProviders()])
                            onToast(pick('Key 已删除', 'Key deleted'), 'info')
                          }}
                          className="btn-ghost !h-8 !px-2"
                          style={{ color: 'var(--danger-text)' }}
                          title={pick('删除 Key', 'Delete Key')}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  )
                })}
                {keys.length === 0 && (
                  <div className="py-8 text-center text-[13px] text-fg-tertiary">
                    {auth?.loggedIn
                      ? pick('暂无 66code Key，点击右上角「新建 Key」立即创建', 'No 66code keys yet. Click "New Key" to create one.')
                      : pick('登录后即可在此管理 66code 官方 API Keys', 'Sign in to manage 66code official API keys here.')}
                  </div>
                )}
              </div>
            </div>

            {/* Group 2: Custom Keys (BYOK) — Full Action Parity! */}
            <div className="surface-card overflow-hidden">
              <div
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-2"
                style={{ borderBottom: '1px solid var(--border-subtle)' }}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-fg">
                    {pick('自定义 Keys（BYOK）', 'Custom API Keys (BYOK)')}
                  </span>
                  <span
                    className="badge-pill font-mono num"
                    style={{ background: 'var(--bg-3)', color: 'var(--text-secondary)' }}
                  >
                    {customProviders.length}
                  </span>
                </div>
                <button onClick={openNewByokModal} className="btn-primary !h-8 text-[12px]">
                  <Plus size={13} />
                  <span>{pick('添加自定义 Key', 'Add Custom Key')}</span>
                </button>
              </div>
              <div>
                {customProviders.map((p, idx) => {
                  const isActive = activeProviderId === p.id
                  const catalogCount = customCatalogCounts[p.id] ?? 0
                  return (
                    <div
                      key={p.id}
                      className="p-4 flex flex-wrap items-center justify-between gap-3"
                      style={idx > 0 ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[14px] font-medium text-fg">{p.name}</span>
                          {isActive && (
                            <span
                              className="badge-pill"
                              style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                            >
                              <CheckCircle2 size={10} />
                              {pick('当前激活', 'Active')}
                            </span>
                          )}
                          <span
                            className="badge-pill font-mono"
                            style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}
                          >
                            {p.kind}
                          </span>
                          <span
                            className="badge-pill font-mono num"
                            style={{ background: 'var(--bg-3)', color: 'var(--text-secondary)' }}
                          >
                            {catalogCount > 0
                              ? pick(`已配 ${catalogCount} 个模型`, `${catalogCount} Models`)
                              : pick('未限定模型', 'All Models')}
                          </span>
                        </div>
                        <div className="font-mono text-[12px] text-fg-tertiary mt-1 flex flex-wrap gap-3">
                          <span>{p.baseUrl}</span>
                          <span>{p.apiKeyMasked || pick('未设置密钥', 'No key')}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {!isActive && (
                          <button
                            onClick={async () => {
                              try {
                                await onSelectActiveProvider(p.id)
                                onToast(
                                  pick(
                                    `已激活自定义 Key「${p.name}」，一键启动与本地代理将立即使用此接口`,
                                    `Activated custom key "${p.name}" for launch & local proxy`,
                                  ),
                                  'success',
                                )
                              } catch (err) {
                                onToast(String(err), 'error')
                              }
                            }}
                            className="btn-primary !h-8 text-[12px]"
                          >
                            {pick('设为激活', 'Set Active')}
                          </button>
                        )}
                        <button
                          onClick={() =>
                            setCatalogTarget({
                              scopeId: p.id,
                              title: p.name,
                              baseUrl: p.baseUrl,
                              apiFormat: p.apiFormat,
                            })
                          }
                          className="btn-secondary !h-8 text-[12px]"
                        >
                          <Radar size={12} />
                          <span>{pick('可用模型 / 探测', 'Models / Probe')}</span>
                        </button>
                        <button
                          onClick={() => void openEditByokModal(p)}
                          className="btn-secondary !h-8 text-[12px]"
                        >
                          <Pencil size={12} />
                          <span>{pick('编辑', 'Edit')}</span>
                        </button>
                        <button
                          onClick={async () => {
                            try {
                              const rawKey = await ipc.getProviderRawKey(p.id)
                              await navigator.clipboard.writeText(rawKey)
                              onToast(
                                pick('自定义 API 密钥已复制到剪贴板', 'Custom API key copied'),
                                'info',
                              )
                            } catch (err) {
                              onToast(String(err), 'error')
                            }
                          }}
                          className="btn-secondary !h-8 text-[12px]"
                        >
                          <Copy size={12} />
                          <span>{pick('复制密钥', 'Copy Key')}</span>
                        </button>
                        <button
                          onClick={async () => {
                            await ipc.deleteProvider(p.id)
                            await onRefreshProviders()
                            onToast(
                              pick(`已删除自定义 Key「${p.name}」`, `Deleted custom key "${p.name}"`),
                              'info',
                            )
                          }}
                          className="btn-ghost !h-8 !px-2"
                          style={{ color: 'var(--danger-text)' }}
                          title={pick('删除', 'Delete')}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  )
                })}
                {customProviders.length === 0 && (
                  <div className="py-8 text-center text-[13px] text-fg-tertiary">
                    {pick(
                      '暂无自定义 Key。可点击右上角「添加自定义 Key」接入 OpenAI / Anthropic / DeepSeek 或任意中转站。',
                      'No custom keys yet. Click "Add Custom Key" to connect OpenAI, Anthropic, DeepSeek, or any relay.',
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Live Model Pricing */}
        {subTab === 'pricing' && (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex flex-wrap items-center justify-between gap-2"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">
                {pick(
                  '模型价目（人民币 / 1M Tokens 或按次）',
                  'Model Pricing (CNY per 1M Tokens or Per Call)',
                )}
              </span>
              <input
                value={priceSearch}
                onChange={(e) => setPriceSearch(e.target.value)}
                placeholder={pick('筛选模型或平台...', 'Filter models or vendor...')}
                className="input-field !w-[240px] !h-8"
              />
            </div>
            <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead>
                  <tr style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}>
                    <th className="py-2.5 px-4 font-medium">{pick('模型', 'Model')}</th>
                    <th className="py-2.5 px-3 font-medium">{pick('平台', 'Platform')}</th>
                    <th className="py-2.5 px-3 font-medium text-right">{pick('倍率', 'Rate')}</th>
                    <th className="py-2.5 px-3 font-medium text-right">{pick('输入价', 'Input')}</th>
                    <th className="py-2.5 px-4 font-medium text-right">
                      {pick('输出价 / 按次价', 'Output / Per Call')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPricing.slice(0, 120).map((m) => (
                    <tr key={m.model} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td className="py-2.5 px-4 font-mono text-fg">{m.model}</td>
                      <td className="py-2.5 px-3 text-fg-tertiary">{m.platform}</td>
                      <td className="py-2.5 px-3 text-right font-mono num text-fg-secondary">
                        {m.multiplier != null ? `×${m.multiplier}` : pick('按次', 'Call')}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono num text-fg">
                        {m.input_price != null ? `¥${m.input_price}` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono num text-fg">
                        {m.output_price != null
                          ? `¥${m.output_price}`
                          : m.per_request_price != null
                            ? `¥${m.per_request_price}/${pick('次', 'call')}`
                            : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit 66code Key Modal (Web-Parity 4-Way Model Filter!) */}
      {keyModalOpen && (
        <div className="modal-backdrop p-4" onClick={() => !keySaving && setKeyModalOpen(false)}>
          <div
            className="modal-panel p-5 !max-w-[820px] w-full max-h-[88vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 shrink-0">
              <div>
                <h3 className="text-[15.5px] font-semibold text-fg">
                  {editingKey
                    ? pick('编辑 API Key 可用模型', 'Edit API Key Allowed Models')
                    : pick('新建 66code API Key', 'Create 66code API Key')}
                </h3>
                <p className="text-[12px] text-fg-secondary mt-0.5">
                  {pick(
                    '与 66code 网页控制台一致：支持场景预设、类型、档位与厂牌多维筛选',
                    'Same 4-way filter as the 66code web console: presets, modality, tier & vendor',
                  )}
                </p>
              </div>
              <button
                onClick={() => !keySaving && setKeyModalOpen(false)}
                className="btn-ghost !h-7 !w-7 !p-0 shrink-0"
              >
                <X size={15} />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3.5 pr-0.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={keyNameInput}
                  onChange={(e) => setKeyNameInput(e.target.value)}
                  placeholder={pick('Key 名称，如 Codex / Claude 主力', 'Key name, e.g. Codex / Claude')}
                  className="input-field"
                />
                <input
                  type="number"
                  value={keyQuotaInput}
                  onChange={(e) => setKeyQuotaInput(e.target.value)}
                  placeholder={pick('额度上限（可选，留空为不限）', 'Quota limit (optional)')}
                  className="input-field font-mono num"
                />
              </div>

              {/* 3 Scope Cards */}
              <div className="grid grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      id: 'default',
                      title: pick('常用模型', 'Default'),
                      desc: pick('精选主力模型，随版本自动更新', 'Curated flagship models'),
                      icon: Sparkles,
                    },
                    {
                      id: 'all',
                      title: pick('全部模型', 'All Models'),
                      desc: pick(`站内全部在售模型 (${pricing.length})`, `All live models (${pricing.length})`),
                      icon: Layers,
                    },
                    {
                      id: 'custom',
                      title: pick('自选模型', 'Custom Selection'),
                      desc:
                        keyAllowedModels.length > 0
                          ? pick(`已勾选 ${keyAllowedModels.length} 个模型`, `${keyAllowedModels.length} selected`)
                          : pick('仅勾选的模型可被该 Key 调用', 'Restrict key to selected models'),
                      icon: SlidersHorizontal,
                    },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon
                  const active = keyScopeMode === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setKeyScopeMode(opt.id)}
                      className="p-3 rounded-[10px] text-left cursor-pointer transition-colors"
                      style={{
                        background: active ? 'var(--select-bg)' : 'var(--bg-2)',
                        border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <Icon
                          size={14}
                          style={{ color: active ? 'var(--brand)' : 'var(--text-secondary)' }}
                        />
                        {active && <Check size={13} style={{ color: 'var(--brand)' }} />}
                      </div>
                      <div className="text-[13px] font-medium text-fg mt-2">{opt.title}</div>
                      <div className="text-[11.5px] text-fg-tertiary mt-0.5 leading-snug">
                        {opt.desc}
                      </div>
                    </button>
                  )
                })}
              </div>

              {/* Web-Parity 4-Way Model Filter Picker */}
              {keyScopeMode === 'custom' && (
                <KeyModelFilterPicker
                  catalog={pricing}
                  selectedModels={keyAllowedModels}
                  onChangeSelected={setKeyAllowedModels}
                />
              )}
            </div>

            <div
              className="flex justify-end gap-2 mt-4 pt-3 shrink-0"
              style={{ borderTop: '1px solid var(--border-subtle)' }}
            >
              <button
                type="button"
                disabled={keySaving}
                onClick={() => setKeyModalOpen(false)}
                className="btn-ghost"
              >
                {pick('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={keySaving}
                onClick={() => void handleSaveKeyModal()}
                className="btn-primary"
              >
                {keySaving ? <Loader2 size={13} className="animate-spin" /> : null}
                <span>
                  {editingKey
                    ? pick('保存修改', 'Save Changes')
                    : pick('创建并设为激活 Key', 'Create & Activate')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Newly Created Key Reveal Modal */}
      {createdKeyReveal && (
        <div className="modal-backdrop p-4" onClick={() => setCreatedKeyReveal(null)}>
          <div className="modal-panel p-5 !max-w-[500px] w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-[15.5px] font-semibold text-fg">
                {pick('API Key 创建成功', 'API Key Created')}
              </h3>
              <button
                onClick={() => setCreatedKeyReveal(null)}
                className="btn-ghost !h-7 !w-7 !p-0"
              >
                <X size={15} />
              </button>
            </div>
            <p className="text-[12.5px] text-fg-secondary mb-3">
              {pick(
                '已自动设为当前激活 Key 并同步至本地代理，你也可以立即复制备份：',
                'Automatically activated and synced to your local proxy. Copy it for backup:',
              )}
            </p>
            <div
              className="p-3 rounded-[8px] font-mono text-[12px] break-all text-fg mb-4"
              style={{ background: 'var(--bg-1)', border: '1px solid var(--border-subtle)' }}
            >
              {createdKeyReveal}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(createdKeyReveal)
                  onToast(pick('Key 已复制到剪贴板', 'Key copied to clipboard'), 'success')
                }}
                className="btn-primary"
              >
                <Copy size={13} />
                <span>{pick('复制密钥', 'Copy Key')}</span>
              </button>
              <button
                type="button"
                onClick={() => setCreatedKeyReveal(null)}
                className="btn-secondary"
              >
                {pick('完成', 'Done')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Custom BYOK Modal (displays live probed model names + inline simple config + Follow Official Defaults!) */}
      {byokModal && (
        <div className="modal-backdrop p-4" onClick={() => !byokSaving && setByokModal(false)}>
          <div
            className="modal-panel p-5 !max-w-[760px] w-full max-h-[88vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 shrink-0">
              <div>
                <h3 className="text-[15.5px] font-semibold text-fg">
                  {editingByokId
                    ? pick('编辑自定义 Key（BYOK）', 'Edit Custom Key (BYOK)')
                    : pick('添加自定义 Key（BYOK）', 'Add Custom API Key (BYOK)')}
                </h3>
                <p className="text-[12px] text-fg-secondary mt-0.5">
                  {pick(
                    '填写接口与密钥后可直接探测并展示可用模型名，每个模型默认跟随精准官方规格，也可按需微调',
                    'Probe live model IDs immediately; each selected model follows accurate official specs by default',
                  )}
                </p>
              </div>
              <button
                onClick={() => !byokSaving && setByokModal(false)}
                className="btn-ghost !h-7 !w-7 !p-0"
              >
                <X size={15} />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3.5 pr-0.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={byokName}
                  onChange={(e) => setByokName(e.target.value)}
                  placeholder={pick('名称（如 OpenAI 官方 / DeepSeek）', 'Name (e.g. OpenAI / DeepSeek)')}
                  className="input-field"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={byokKind}
                    onChange={(e) => setByokKind(e.target.value)}
                    className="input-field"
                  >
                    <option value="openai">OpenAI / Compatible</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="deepseek">DeepSeek</option>
                    <option value="custom">Custom</option>
                  </select>
                  <select
                    value={byokApiFormat}
                    onChange={(e) =>
                      setByokApiFormat(
                        e.target.value as 'auto' | 'openai-chat' | 'anthropic' | 'openai-responses',
                      )
                    }
                    className="input-field"
                  >
                    <option value="auto">{pick('自动协议', 'Auto Protocol')}</option>
                    <option value="openai-chat">OpenAI Chat</option>
                    <option value="openai-responses">OpenAI Responses</option>
                    <option value="anthropic">Anthropic Messages</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={byokUrl}
                  onChange={(e) => setByokUrl(e.target.value)}
                  placeholder="Base URL (e.g. https://api.openai.com/v1)"
                  className="input-field font-mono"
                />
                <input
                  type="password"
                  value={byokKey}
                  onChange={(e) => setByokKey(e.target.value)}
                  placeholder={
                    editingByokId
                      ? pick('留空保留原密钥，填写则更新密钥', 'Leave blank to keep existing key')
                      : 'API Key (sk-...)'
                  }
                  className="input-field font-mono"
                />
              </div>

              {/* Probe Toolbar + Manual Model Add */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={byokProbing || !byokUrl.trim()}
                  onClick={() => void handleProbeByok()}
                  className="btn-secondary !h-8 text-[12px]"
                >
                  {byokProbing ? <Loader2 size={12} className="animate-spin" /> : <Radar size={12} />}
                  <span>
                    {byokProbing
                      ? pick('正在探测可用模型...', 'Probing models...')
                      : pick('探测可用模型', 'Probe Available Models')}
                  </span>
                </button>

                <div className="flex items-center gap-1.5">
                  <input
                    value={byokManualModel}
                    onChange={(e) => setByokManualModel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleAddByokManualModel()
                      }
                    }}
                    placeholder={pick('手动添加模型 ID...', 'Add model ID manually...')}
                    className="input-field !h-8 !w-48 font-mono text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={handleAddByokManualModel}
                    className="btn-secondary !h-8 text-[12px]"
                  >
                    <Plus size={12} />
                    <span>{pick('添加', 'Add')}</span>
                  </button>
                </div>
              </div>

              {/* Probed Model Names Display (VISIBLE model names, searchable, click-to-toggle!) */}
              {byokProbedModels.length > 0 && (
                <div
                  className="rounded-[10px] p-3 flex flex-col gap-2"
                  style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-fg num">
                      {pick(
                        `探测到 ${byokProbedModels.length} 个模型（点击模型名勾选加入下方配置）`,
                        `Probed ${byokProbedModels.length} models (click a model name to select)`,
                      )}
                    </span>
                    <div className="relative">
                      <Search
                        size={11}
                        className="absolute left-2 top-1/2 -translate-y-1/2 text-fg-tertiary pointer-events-none"
                      />
                      <input
                        value={byokProbeSearch}
                        onChange={(e) => setByokProbeSearch(e.target.value)}
                        placeholder={pick('搜索模型名...', 'Filter model names...')}
                        className="input-field !h-7 !pl-6 !w-44 text-[11.5px]"
                      />
                    </div>
                  </div>
                  <div className="max-h-36 overflow-y-auto flex flex-wrap gap-1.5">
                    {filteredByokProbed.map((pm) => {
                      const picked = byokCatalogEntries.some((e) => e.model === pm.id)
                      return (
                        <button
                          key={pm.id}
                          type="button"
                          onClick={() => toggleByokProbedModel(pm)}
                          className="inline-flex items-center gap-1 px-2.5 h-7 rounded-[7px] font-mono text-[11.5px] cursor-pointer transition-colors"
                          style={{
                            background: picked ? 'var(--select-bg)' : 'var(--bg-3)',
                            border: `1px solid ${picked ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                            color: picked ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          {picked && <Check size={11} />}
                          <span>{pm.id}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Selected Models Inline Simple Config (Follow Official Defaults ON by default + quick overrides!) */}
              {byokCatalogEntries.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="text-[12px] font-medium text-fg-secondary num">
                    {pick(
                      `已选 ${byokCatalogEntries.length} 个模型 · 支持跟随官方配置或自定义上下文/推理/多模态`,
                      `${byokCatalogEntries.length} selected models · Follow official specs or customize`,
                    )}
                  </div>
                  {byokCatalogEntries.map((entry) => {
                    const followOfficial = entry.followOfficialDefaults ?? true
                    const spec = inferOfficialSpecLocal(entry.model)
                    return (
                      <div
                        key={entry.model}
                        className="rounded-[9px] p-3 flex flex-col gap-2"
                        style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[12.5px] font-semibold text-fg">
                            {entry.model}
                          </span>
                          <div className="flex items-center gap-2">
                            <label
                              className="inline-flex items-center gap-1.5 h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer"
                              style={{
                                background: followOfficial ? 'var(--success-soft)' : 'var(--bg-3)',
                                color: followOfficial
                                  ? 'var(--success-text)'
                                  : 'var(--text-secondary)',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={followOfficial}
                                onChange={(e) =>
                                  updateByokEntry(entry.model, {
                                    followOfficialDefaults: e.target.checked,
                                  })
                                }
                              />
                              <ShieldCheck size={11} />
                              <span>{pick('跟随官方配置', 'Follow Official')}</span>
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                setByokCatalogEntries((prev) =>
                                  prev.filter((x) => x.model !== entry.model),
                                )
                              }
                              className="btn-ghost !h-6 !w-6 !p-0 text-fg-tertiary"
                            >
                              <X size={12} />
                            </button>
                          </div>
                        </div>

                        {followOfficial ? (
                          <div className="text-[11.5px] font-mono num text-fg-secondary flex flex-wrap gap-2">
                            <span>{spec.family}</span>
                            <span>·</span>
                            <span>
                              {pick('上下文', 'Ctx')} {formatCtxShort(entry.contextWindow)}
                            </span>
                            <span>·</span>
                            <span>
                              {pick('推理', 'Reasoning')} {entry.reasoningLevels.join('/')}
                            </span>
                            <span>·</span>
                            <span>
                              {[
                                pick('文本', 'Text'),
                                entry.imageInput ? pick('图片', 'Image') : null,
                                entry.audioInput ? pick('音频', 'Audio') : null,
                              ]
                                .filter(Boolean)
                                .join('+')}
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2.5 pt-1 text-[11.5px]">
                            <div className="flex items-center gap-1">
                              <span className="text-fg-tertiary">{pick('上下文', 'Ctx')}</span>
                              {BYOK_CONTEXT_PRESETS.map((cp) => (
                                <button
                                  key={cp.label}
                                  type="button"
                                  onClick={() =>
                                    updateByokEntry(entry.model, {
                                      followOfficialDefaults: false,
                                      contextWindow: cp.value,
                                    })
                                  }
                                  className="px-1.5 h-6 rounded-[5px] font-mono text-[11px] cursor-pointer"
                                  style={{
                                    background:
                                      entry.contextWindow === cp.value
                                        ? 'var(--select-bg)'
                                        : 'var(--bg-3)',
                                    color:
                                      entry.contextWindow === cp.value
                                        ? 'var(--accent-text)'
                                        : 'var(--text-secondary)',
                                  }}
                                >
                                  {cp.label}
                                </button>
                              ))}
                            </div>

                            <div className="flex items-center gap-1">
                              <span className="text-fg-tertiary">{pick('默认推理', 'Reasoning')}</span>
                              <select
                                value={entry.defaultReasoningLevel}
                                onChange={(e) => {
                                  const val = e.target.value
                                  const nextLevels = entry.reasoningLevels.includes(val)
                                    ? entry.reasoningLevels
                                    : [...entry.reasoningLevels, val]
                                  updateByokEntry(entry.model, {
                                    followOfficialDefaults: false,
                                    defaultReasoningLevel: val,
                                    reasoningLevels: nextLevels,
                                  })
                                }}
                                className="h-6 px-1.5 rounded-[5px] text-[11px] font-mono"
                                style={{
                                  background: 'var(--bg-3)',
                                  border: '1px solid var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }}
                              >
                                {BYOK_REASONING_PRESETS.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {locale === 'en' ? opt.en : opt.zh} ({opt.id})
                                  </option>
                                ))}
                              </select>
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                updateByokEntry(entry.model, {
                                  followOfficialDefaults: false,
                                  imageInput: !entry.imageInput,
                                })
                              }
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-[5px] text-[11px] cursor-pointer"
                              style={{
                                background: entry.imageInput ? 'var(--select-bg)' : 'var(--bg-3)',
                                color: entry.imageInput
                                  ? 'var(--accent-text)'
                                  : 'var(--text-tertiary)',
                              }}
                            >
                              <ImageIcon size={11} />
                              <span>{pick('图片', 'Image')}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                updateByokEntry(entry.model, {
                                  followOfficialDefaults: false,
                                  audioInput: !entry.audioInput,
                                })
                              }
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-[5px] text-[11px] cursor-pointer"
                              style={{
                                background: entry.audioInput ? 'var(--select-bg)' : 'var(--bg-3)',
                                color: entry.audioInput
                                  ? 'var(--accent-text)'
                                  : 'var(--text-tertiary)',
                              }}
                            >
                              <Mic size={11} />
                              <span>{pick('音频', 'Audio')}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div
              className="flex justify-end gap-2 mt-4 pt-3 shrink-0"
              style={{ borderTop: '1px solid var(--border-subtle)' }}
            >
              <button
                type="button"
                disabled={byokSaving}
                onClick={() => setByokModal(false)}
                className="btn-ghost"
              >
                {pick('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={byokSaving}
                onClick={() => void handleSaveByok()}
                className="btn-primary"
              >
                {byokSaving ? <Loader2 size={13} className="animate-spin" /> : null}
                <span>{pick('保存自定义 Key', 'Save Custom Key')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Key Model Capabilities Catalog Modal */}
      {catalogTarget && (
        <KeyModelCatalogModal
          open
          scopeId={catalogTarget.scopeId}
          providerId={catalogTarget.providerId}
          keyId={catalogTarget.keyId}
          title={catalogTarget.title}
          baseUrl={catalogTarget.baseUrl}
          apiKey={catalogTarget.apiKey}
          apiFormat={catalogTarget.apiFormat}
          onClose={() => setCatalogTarget(null)}
          onSaved={async () => {
            await Promise.all([onRefreshAuth(), onRefreshProviders()])
          }}
          onToast={onToast}
        />
      )}
    </div>
  )
}
