import React, { useEffect, useState } from 'react'
import {
  KeyRound,
  Plus,
  Copy,
  Trash2,
  CreditCard,
  Gift,
  LogOut,
  ExternalLink,
  CheckCircle2,
  Globe,
  RefreshCw,
  X,
  ClipboardPaste,
  SlidersHorizontal,
  Radar,
  Check,
  Search,
  Sparkles,
  Layers,
  Loader2,
} from 'lucide-react'
import { ipc, type AuthState, type SixSixCodeGroup } from '@/lib/ipc'
import { KeyModelCatalogModal } from '@/components/KeyModelCatalogModal'
import type {
  PricingModel,
  ProviderConfig,
  SixSixCodeApiKey,
} from '@codedeck/shared/types'

interface AccountPageProps {
  auth: AuthState | null
  providers: ProviderConfig[]
  onOpenLogin: () => void
  onRefreshAuth: () => Promise<void>
  onRefreshProviders: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const AccountPage: React.FC<AccountPageProps> = ({
  auth,
  providers,
  onOpenLogin,
  onRefreshAuth,
  onRefreshProviders,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'keys' | 'recharge' | 'pricing' | 'byok'>('keys')
  const [keys, setKeys] = useState<SixSixCodeApiKey[]>([])
  const [groups, setGroups] = useState<SixSixCodeGroup[]>([])
  const [pricing, setPricing] = useState<PricingModel[]>([])
  const [priceSearch, setPriceSearch] = useState('')

  // Create / Edit 66code Key modal (aligned with 66code web console 3-scope model picker)
  const [keyModalOpen, setKeyModalOpen] = useState(false)
  const [editingKey, setEditingKey] = useState<SixSixCodeApiKey | null>(null)
  const [keyNameInput, setKeyNameInput] = useState('')
  const [keyQuotaInput, setKeyQuotaInput] = useState('')
  const [keyScopeMode, setKeyScopeMode] = useState<'default' | 'all' | 'custom'>('default')
  const [keyAllowedModels, setKeyAllowedModels] = useState<string[]>([])
  const [keyModelSearch, setKeyModelSearch] = useState('')
  const [keySaving, setKeySaving] = useState(false)
  const [createdKeyReveal, setCreatedKeyReveal] = useState<string | null>(null)

  // Key Model Capability Catalog Modal (Probe + Context / Reasoning / Image Input)
  const [catalogTarget, setCatalogTarget] = useState<{
    scopeId: string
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
        title: '66code (主力直连)',
        baseUrl: 'https://api.66code.cc',
      }
    }
    return null
  })

  // Quick probe preview inside Add BYOK modal
  const [byokProbing, setByokProbing] = useState(false)
  const [byokProbedCount, setByokProbedCount] = useState<number | null>(null)

  // Recharge & Redeem (persisted pending trade number + gentle auto-polling)
  const [amount, setAmount] = useState(50)
  const [payMethod, setPayMethod] = useState<'alipay' | 'usdt'>('alipay')
  const [pendingTradeNo, setPendingTradeNo] = useState<string | null>(() => {
    try {
      return localStorage.getItem('codedeck_pending_trade_no') || null
    } catch {
      return null
    }
  })
  const [redeemCode, setRedeemCode] = useState('')

  useEffect(() => {
    try {
      if (pendingTradeNo) localStorage.setItem('codedeck_pending_trade_no', pendingTradeNo)
      else localStorage.removeItem('codedeck_pending_trade_no')
    } catch {
      // ignore
    }
  }, [pendingTradeNo])

  useEffect(() => {
    if (!pendingTradeNo || !auth?.loggedIn) return
    let stopped = false
    let attempts = 0
    const timer = setInterval(async () => {
      if (stopped) return
      attempts += 1
      if (attempts > 60) {
        clearInterval(timer)
        return
      }
      try {
        const res = await ipc.verify66codeOrder(pendingTradeNo)
        if (res.paid || res.status === 'COMPLETED') {
          stopped = true
          clearInterval(timer)
          setPendingTradeNo(null)
          await onRefreshAuth()
          onToast('充值已自动核验到账，余额已更新！', 'success')
        }
      } catch {
        // ignore transient poll errors
      }
    }, 4500)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [pendingTradeNo, auth?.loggedIn, onRefreshAuth, onToast])

  // BYOK form
  const [byokModal, setByokModal] = useState(false)
  const [byokName, setByokName] = useState('')
  const [byokKind, setByokKind] = useState('openai')
  const [byokApiFormat, setByokApiFormat] = useState<'auto' | 'openai-chat' | 'anthropic' | 'openai-responses'>('auto')
  const [byokUrl, setByokUrl] = useState('')
  const [byokKey, setByokKey] = useState('')
  const [usageDash, setUsageDash] = useState<Record<string, unknown> | null>(null)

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

  const defaultGroupId =
    groups.find((g) => g.is_default && g.subscription_type !== 'subscription')?.id ??
    groups.find((g) => g.subscription_type !== 'subscription')?.id
  const fullGroupId =
    groups.find((g) => !g.is_default && g.subscription_type !== 'subscription')?.id ??
    defaultGroupId

  const openCreateKeyModal = () => {
    setEditingKey(null)
    setKeyNameInput('')
    setKeyQuotaInput('')
    setKeyScopeMode('default')
    setKeyAllowedModels([])
    setKeyModelSearch('')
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
    } else if (fullGroupId && defaultGroupId && k.group_id === fullGroupId && fullGroupId !== defaultGroupId) {
      setKeyScopeMode('all')
      setKeyAllowedModels([])
    } else {
      setKeyScopeMode('default')
      setKeyAllowedModels([])
    }
    setKeyModelSearch('')
    setKeyModalOpen(true)
  }

  const toggleAllowedModel = (modelId: string) => {
    setKeyAllowedModels((prev) =>
      prev.includes(modelId) ? prev.filter((m) => m !== modelId) : [...prev, modelId],
    )
  }

  const handleSaveKeyModal = async () => {
    if (!keyNameInput.trim()) {
      onToast('请输入 API Key 名称', 'error')
      return
    }
    if (keyScopeMode === 'custom' && keyAllowedModels.length === 0) {
      onToast('自选模型模式下请至少勾选 1 个可用模型', 'error')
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
        onToast('API Key 名称与可用模型权限已更新', 'success')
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
        onToast('API Key 创建成功并已设为当前激活 Key', 'success')
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setKeySaving(false)
    }
  }

  const handleCreateOrder = async () => {
    try {
      const res = await ipc.create66codeOrder(amount, payMethod)
      const tradeNo = String(res.out_trade_no || '')
      const payUrl = String(res.pay_url || res.payment_url || res.checkout_url || `${auth?.webBase || 'https://www.66code.cc'}/wallet`)
      if (tradeNo) setPendingTradeNo(tradeNo)
      await ipc.openExternal(payUrl)
      onToast('已在系统浏览器打开收银台，付款完成后点「核验到账」或等待自动入账', 'info')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleVerifyOrder = async () => {
    if (!pendingTradeNo) return
    try {
      const res = await ipc.verify66codeOrder(pendingTradeNo)
      if (res.paid || res.status === 'COMPLETED') {
        setPendingTradeNo(null)
        await onRefreshAuth()
        onToast('充值已核验到账，余额已更新！', 'success')
      } else {
        onToast(`订单 ${pendingTradeNo} 当前状态：${String(res.status || '待支付')}`, 'info')
      }
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleRedeem = async () => {
    if (!redeemCode.trim()) return
    try {
      const res = await ipc.redeem66codeCode(redeemCode.trim())
      setRedeemCode('')
      await onRefreshAuth()
      onToast(String(res.message || '兑换码核销成功'), 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handlePasteClipboardRedeem = async () => {
    const text = (await ipc.readClipboard()).trim()
    if (text) {
      setRedeemCode(text)
      onToast('已从剪贴板填入兑换码', 'info')
    }
  }

  const handleSaveByok = async () => {
    if (!byokName.trim() || !byokUrl.trim()) return
    const id = `byok-${byokName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`
    await ipc.saveProvider({
      id,
      name: byokName.trim(),
      kind: byokKind,
      apiFormat: byokApiFormat,
      baseUrl: byokUrl.trim(),
      apiKey: byokKey.trim() || undefined,
      priority: providers.length + 1,
    })
    await onRefreshProviders()
    setByokModal(false)
    setByokName('')
    setByokUrl('')
    setByokKey('')
    onToast('已添加 BYOK 供应商（密钥安全存入系统钥匙串）', 'success')
  }

  const filteredPricing = pricing.filter(
    (m) =>
      !priceSearch.trim() ||
      m.model.toLowerCase().includes(priceSearch.toLowerCase()) ||
      m.platform.toLowerCase().includes(priceSearch.toLowerCase()),
  )

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-[1220px] mx-auto flex flex-col gap-5">
        {/* Top Account Banner */}
        <div className="surface-card p-5 flex flex-wrap items-center justify-between gap-4">
          {auth?.loggedIn && auth.user ? (
            <>
              <div>
                <div className="flex items-center gap-2.5">
                  <h1 className="text-[20px] font-semibold tracking-tight text-fg">
                    {auth.user.username || auth.user.email}
                  </h1>
                  <span
                    className="badge-pill"
                    style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                  >
                    66code 已登录
                  </span>
                  {usageDash && typeof usageDash.today_cost === 'number' && (
                    <span
                      className="badge-pill font-mono num"
                      style={{ background: 'var(--bg-3)', color: 'var(--text-secondary)' }}
                    >
                      今日云端消耗 ¥{Number(usageDash.today_cost).toFixed(2)}
                    </span>
                  )}
                </div>
                <div className="text-[12.5px] text-fg-secondary mt-1 flex flex-wrap items-center gap-4">
                  <span>{auth.user.email}</span>
                  <span className="num font-mono">
                    余额：<strong className="text-fg text-[15px]">¥{Number(auth.user.balance || 0).toFixed(2)}</strong>（¥1 = $1 站内额度）
                  </span>
                  <span className="num font-mono text-fg-tertiary">并发上限：{auth.user.concurrency}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void ipc.openExternal(`${auth.webBase}/studio`)}
                  className="btn-secondary !h-8 text-[12px]"
                >
                  <ExternalLink size={13} />
                  <span>网页创作实验室</span>
                </button>
                <button
                  onClick={() => void ipc.openExternal(`${auth.webBase}/tickets`)}
                  className="btn-ghost !h-8 text-[12px]"
                >
                  <span>工单与返佣</span>
                </button>
                <button
                  onClick={async () => {
                    await ipc.logout66code()
                    await Promise.all([onRefreshAuth(), onRefreshProviders()])
                    onToast('已退出 66code 账号并解绑旧密钥', 'info')
                  }}
                  className="btn-ghost !h-8 text-[12px]"
                  style={{ color: 'var(--danger-text)' }}
                >
                  <LogOut size={13} />
                  <span>退出</span>
                </button>
              </div>
            </>
          ) : (
            <div className="w-full flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-[18px] font-semibold text-fg">当前未登录 66code</h1>
                <p className="text-[12.5px] text-fg-secondary mt-0.5">
                  登录后可管理云端 Key 与余额充值，或在下方继续使用你的自定义 API Key。
                </p>
              </div>
              <button onClick={onOpenLogin} className="btn-primary">
                <span>前往登录页面</span>
              </button>
            </div>
          )}
        </div>

        {/* Sub-navigation Tabs (Clean 4 tabs — Downgrade test removed) */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-[9px] w-fit" style={{ background: 'var(--bg-2)' }}>
          {(
            [
              ['keys', 'API Keys', KeyRound],
              ['recharge', '充值与兑换码', CreditCard],
              ['pricing', `模型价目 (${pricing.length})`, Globe],
              ['byok', `自定义接口 (${providers.length})`, Plus],
            ] as const
          ).map(([id, lbl, Icon]) => (
            <button
              key={id}
              onClick={() => setSubTab(id)}
              className="flex items-center gap-1.5 px-3 h-8 rounded-[6px] text-[12.5px] font-medium cursor-pointer"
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

        {/* Tab 1: API Keys */}
        {subTab === 'keys' && (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex items-center justify-between"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">我的 66code API Keys（选中即自动用于 Agent 配置与本地代理）</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() =>
                    setCatalogTarget({
                      scopeId: '66code-official',
                      title: '66code (主力直连)',
                      baseUrl: auth?.apiBase || 'https://api.66code.cc',
                    })
                  }
                  className="btn-secondary !h-8 text-[12px]"
                >
                  <Radar size={12} />
                  <span>探测与模型能力</span>
                </button>
                <button onClick={() => void loadAccountData()} className="btn-ghost !h-8 text-[12px]">
                  <RefreshCw size={12} />
                </button>
                <button
                  onClick={openCreateKeyModal}
                  disabled={!auth?.loggedIn}
                  className="btn-primary !h-8 text-[12px]"
                >
                  <Plus size={13} />
                  <span>新建 Key</span>
                </button>
              </div>
            </div>
            <div>
              {keys.map((k, idx) => {
                const isSelected = auth?.selectedKeyId === k.id
                const allowedCount = k.allowed_models?.length ?? 0
                return (
                  <div
                    key={k.id}
                    className="p-4 flex flex-wrap items-center justify-between gap-3"
                    style={idx > 0 ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-medium text-fg">{k.name}</span>
                        {isSelected && (
                          <span
                            className="badge-pill"
                            style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                          >
                            <CheckCircle2 size={10} />
                            当前激活
                          </span>
                        )}
                        <span
                          className="badge-pill font-mono num"
                          style={{ background: 'var(--bg-3)', color: 'var(--text-secondary)' }}
                        >
                          {allowedCount > 0 ? `自选 ${allowedCount} 个模型` : '分组默认模型'}
                        </span>
                      </div>
                      <div className="font-mono num text-[12px] text-fg-tertiary mt-1 flex flex-wrap gap-4">
                        <span>{k.key.slice(0, 10)}••••{k.key.slice(-4)}</span>
                        <span>已用 ¥{k.quota_used.toFixed(2)}{k.quota > 0 ? ` / ¥${k.quota}` : '（不限额）'}</span>
                        {k.rate_limit_5h > 0 && <span>5h: ¥{k.usage_5h.toFixed(2)}/¥{k.rate_limit_5h}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {!isSelected && (
                        <button
                          onClick={async () => {
                            await ipc.selectActive66codeKey(k.id, k.key)
                            await onRefreshAuth()
                            await onRefreshProviders()
                            onToast(`已激活 Key「${k.name}」并同步到本地代理`, 'success')
                          }}
                          className="btn-primary !h-8 text-[12px]"
                        >
                          设为激活 Key
                        </button>
                      )}
                      <button
                        onClick={() => openEditKeyModal(k)}
                        className="btn-secondary !h-8 text-[12px]"
                      >
                        <SlidersHorizontal size={12} />
                        <span>可用模型</span>
                      </button>
                      <button
                        onClick={() =>
                          setCatalogTarget({
                            scopeId: '66code-official',
                            title: `66code · ${k.name}`,
                            baseUrl: auth?.apiBase || 'https://api.66code.cc',
                            apiKey: k.key,
                          })
                        }
                        className="btn-secondary !h-8 text-[12px]"
                        title="用此 Key 探测可用模型并配置上下文、推理深度与图片输入"
                      >
                        <Radar size={12} />
                        <span>探测/能力</span>
                      </button>
                      <button
                        onClick={async () => {
                          await navigator.clipboard.writeText(k.key)
                          onToast('Key 已复制到剪贴板', 'info')
                        }}
                        className="btn-secondary !h-8 text-[12px]"
                      >
                        <Copy size={12} />
                        <span>复制</span>
                      </button>
                      <button
                        onClick={async () => {
                          await ipc.delete66codeKey(k.id)
                          setKeys(await ipc.list66codeKeys())
                          await Promise.all([onRefreshAuth(), onRefreshProviders()])
                          onToast('Key 已删除', 'info')
                        }}
                        className="btn-ghost !h-8 !px-2"
                        style={{ color: 'var(--danger-text)' }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                )
              })}
              {keys.length === 0 && (
                <div className="py-10 text-center text-[13px] text-fg-tertiary">
                  {auth?.loggedIn ? '暂无 Key，点击右上角「新建 Key」立即创建' : '请先在上方登录 66code 账号'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 2: Recharge & Redeem */}
        {subTab === 'recharge' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="surface-card p-5 flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <CreditCard size={16} style={{ color: 'var(--brand)' }} />
                <h2 className="text-[14px] font-semibold text-fg">在线充值（¥1 = $1 站内额度，余额不过期）</h2>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[10, 50, 100, 200].map((v) => (
                  <button
                    key={v}
                    onClick={() => setAmount(v)}
                    className="h-10 rounded-[8px] font-mono num text-[14px] font-semibold cursor-pointer"
                    style={{
                      background: amount === v ? 'var(--select-bg)' : 'var(--bg-3)',
                      color: amount === v ? 'var(--accent-text)' : 'var(--text-primary)',
                      border: `1px solid ${amount === v ? 'var(--accent-border)' : 'var(--border-default)'}`,
                    }}
                  >
                    ¥{v}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  onClick={() => setPayMethod('alipay')}
                  className="h-10 rounded-[8px] text-[13px] font-medium cursor-pointer"
                  style={{
                    background: payMethod === 'alipay' ? 'var(--select-bg)' : 'var(--bg-3)',
                    color: payMethod === 'alipay' ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${payMethod === 'alipay' ? 'var(--accent-border)' : 'var(--border-default)'}`,
                  }}
                >
                  支付宝（易支付）
                </button>
                <button
                  onClick={() => setPayMethod('usdt')}
                  className="h-10 rounded-[8px] text-[13px] font-medium cursor-pointer"
                  style={{
                    background: payMethod === 'usdt' ? 'var(--select-bg)' : 'var(--bg-3)',
                    color: payMethod === 'usdt' ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${payMethod === 'usdt' ? 'var(--accent-border)' : 'var(--border-default)'}`,
                  }}
                >
                  USDT
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={handleCreateOrder} disabled={!auth?.loggedIn} className="btn-primary flex-1">
                  前往收银台支付 ¥{amount}
                </button>
                {pendingTradeNo && (
                  <button onClick={handleVerifyOrder} className="btn-secondary">
                    核验到账
                  </button>
                )}
              </div>
            </div>

            <div className="surface-card p-5 flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <Gift size={16} style={{ color: 'var(--success-text)' }} />
                <h2 className="text-[14px] font-semibold text-fg">兑换码 / 卡密核销</h2>
              </div>
              <div className="flex gap-2">
                <input
                  value={redeemCode}
                  onChange={(e) => setRedeemCode(e.target.value)}
                  placeholder="粘贴 66code 兑换码"
                  className="input-field font-mono flex-1"
                />
                <button onClick={handlePasteClipboardRedeem} className="btn-secondary" title="从剪贴板自动识别">
                  <ClipboardPaste size={14} />
                  <span>识码</span>
                </button>
              </div>
              <button onClick={handleRedeem} disabled={!auth?.loggedIn} className="btn-primary">
                立即核销到账
              </button>
            </div>
          </div>
        )}

        {/* Tab 3: Live Pricing (Clean, zero internal channel details) */}
        {subTab === 'pricing' && (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex flex-wrap items-center justify-between gap-2"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">模型价目（人民币 / 1M Tokens 或按次）</span>
              <input
                value={priceSearch}
                onChange={(e) => setPriceSearch(e.target.value)}
                placeholder="筛选模型或平台..."
                className="input-field !w-[240px] !h-8"
              />
            </div>
            <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead>
                  <tr style={{ background: 'var(--bg-3)', color: 'var(--text-tertiary)' }}>
                    <th className="py-2.5 px-4 font-medium">模型</th>
                    <th className="py-2.5 px-3 font-medium">平台</th>
                    <th className="py-2.5 px-3 font-medium text-right">倍率</th>
                    <th className="py-2.5 px-3 font-medium text-right">输入价</th>
                    <th className="py-2.5 px-4 font-medium text-right">输出价 / 按次价</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPricing.slice(0, 80).map((m) => (
                    <tr key={m.model} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td className="py-2.5 px-4 font-mono text-fg">{m.model}</td>
                      <td className="py-2.5 px-3 text-fg-tertiary">{m.platform}</td>
                      <td className="py-2.5 px-3 text-right font-mono num text-fg-secondary">
                        {m.multiplier != null ? `×${m.multiplier}` : '按次'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono num text-fg">
                        {m.input_price != null ? `¥${m.input_price}` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono num text-fg">
                        {m.output_price != null
                          ? `¥${m.output_price}`
                          : m.per_request_price != null
                            ? `¥${m.per_request_price}/次`
                            : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 4: BYOK Providers */}
        {subTab === 'byok' && (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex items-center justify-between"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">
                自定义接口（密钥加密存储在本机）
              </span>
              <button onClick={() => setByokModal(true)} className="btn-primary !h-8 text-[12px]">
                <Plus size={13} />
                <span>添加自定义接口</span>
              </button>
            </div>
            <div>
              {providers.map((p, idx) => (
                <div
                  key={p.id}
                  className="p-4 flex items-center justify-between gap-3"
                  style={idx > 0 ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-medium text-fg">{p.name}</span>
                      <span className="badge-pill font-mono bg-surface-3 text-fg-tertiary">{p.kind}</span>
                      {p.isBuiltin66code && (
                        <span className="badge-pill" style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}>
                          一等公民
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[12px] text-fg-tertiary mt-1">
                      {p.baseUrl} · {p.apiKeyMasked || '未设置密钥'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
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
                      <span>探测与模型能力</span>
                    </button>
                    {!p.isBuiltin66code && (
                      <button
                        onClick={async () => {
                          await ipc.deleteProvider(p.id)
                          await onRefreshProviders()
                          onToast(`已删除供应商 ${p.name}`, 'info')
                        }}
                        className="btn-ghost !h-8"
                        style={{ color: 'var(--danger-text)' }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit 66code Key Modal (with 3-scope model picker aligned to 66code web console) */}
      {keyModalOpen && (
        <div className="modal-backdrop" onClick={() => !keySaving && setKeyModalOpen(false)}>
          <div
            className="modal-panel p-5 !max-w-[640px] w-full max-h-[84vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 shrink-0">
              <div>
                <h3 className="text-[15.5px] font-semibold text-fg">
                  {editingKey ? '编辑 API Key 可用模型' : '新建 66code API Key'}
                </h3>
                <p className="text-[12px] text-fg-secondary mt-0.5">
                  与 66code 网页控制台一致：可选择常用主力、全部模型或按需精准自选该 Key 可调用的模型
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
                  placeholder="Key 名称，如 Codex / Claude 主力"
                  className="input-field"
                />
                <input
                  type="number"
                  value={keyQuotaInput}
                  onChange={(e) => setKeyQuotaInput(e.target.value)}
                  placeholder="额度上限（可选，留空为不限）"
                  className="input-field font-mono num"
                />
              </div>

              {/* 3 Scope Cards */}
              <div className="grid grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      id: 'default',
                      title: '常用模型',
                      desc: '精选主力模型，随版本自动更新',
                      icon: Sparkles,
                    },
                    {
                      id: 'all',
                      title: '全部模型',
                      desc: `站内全部在售模型 (${pricing.length})`,
                      icon: Layers,
                    },
                    {
                      id: 'custom',
                      title: '自选模型',
                      desc:
                        keyAllowedModels.length > 0
                          ? `已勾选 ${keyAllowedModels.length} 个模型`
                          : '仅勾选的模型可被该 Key 调用',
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
                        <Icon size={14} style={{ color: active ? 'var(--brand)' : 'var(--text-secondary)' }} />
                        {active && <Check size={13} style={{ color: 'var(--brand)' }} />}
                      </div>
                      <div className="text-[13px] font-medium text-fg mt-2">{opt.title}</div>
                      <div className="text-[11.5px] text-fg-tertiary mt-0.5 leading-snug">{opt.desc}</div>
                    </button>
                  )
                })}
              </div>

              {/* Custom model checklist */}
              {keyScopeMode === 'custom' && (
                <div
                  className="rounded-[10px] p-3 flex flex-col gap-2.5"
                  style={{ background: 'var(--bg-1)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search
                        size={12}
                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-tertiary pointer-events-none"
                      />
                      <input
                        value={keyModelSearch}
                        onChange={(e) => setKeyModelSearch(e.target.value)}
                        placeholder="搜索模型名称或厂商（如 gpt / claude / deepseek）..."
                        className="input-field !h-8 !pl-7 text-[12px]"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const main = pricing
                            .map((m) => m.model)
                            .filter((id) =>
                              ['gpt-6', 'claude-sonnet', 'claude-opus', 'gemini', 'deepseek'].some(
                                (k) => id.toLowerCase().includes(k),
                              ),
                            )
                            .slice(0, 12)
                          setKeyAllowedModels(main)
                        }}
                        className="btn-secondary !h-7 text-[11.5px]"
                      >
                        快选主力
                      </button>
                      {keyAllowedModels.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setKeyAllowedModels([])}
                          className="btn-ghost !h-7 text-[11.5px]"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-52 overflow-y-auto flex flex-wrap gap-1.5">
                    {pricing
                      .filter(
                        (m) =>
                          !keyModelSearch.trim() ||
                          m.model.toLowerCase().includes(keyModelSearch.toLowerCase()) ||
                          m.platform.toLowerCase().includes(keyModelSearch.toLowerCase()),
                      )
                      .slice(0, 120)
                      .map((m) => {
                        const checked = keyAllowedModels.includes(m.model)
                        return (
                          <button
                            key={m.model}
                            type="button"
                            onClick={() => toggleAllowedModel(m.model)}
                            className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[7px] font-mono text-[11.5px] cursor-pointer transition-colors"
                            style={{
                              background: checked ? 'var(--select-bg)' : 'var(--bg-2)',
                              border: `1px solid ${checked ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                              color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                            }}
                          >
                            {checked && <Check size={11} />}
                            <span>{m.model}</span>
                          </button>
                        )
                      })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-4 shrink-0">
              <button onClick={() => setKeyModalOpen(false)} disabled={keySaving} className="btn-secondary">
                取消
              </button>
              <button onClick={() => void handleSaveKeyModal()} disabled={keySaving} className="btn-primary">
                {keySaving ? <Loader2 size={13} className="animate-spin" /> : null}
                <span>{editingKey ? '保存修改' : '创建并激活'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* One-time Key Reveal Modal */}
      {createdKeyReveal && (
        <div className="modal-backdrop">
          <div className="modal-panel p-5">
            <h3 className="text-[15px] font-semibold text-fg mb-2">新密钥已生成并写入系统钥匙串</h3>
            <p className="text-[12.5px] text-fg-secondary mb-3">
              请妥善保存以下密钥，CodeDeck 已自动将其设为当前激活 Key。
            </p>
            <div
              className="p-3 rounded-[8px] font-mono text-[12px] break-all mb-4"
              style={{ background: 'var(--code-bg)', color: 'var(--accent-text)' }}
            >
              {createdKeyReveal}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(createdKeyReveal)
                  onToast('已复制完整 Key', 'success')
                }}
                className="btn-secondary"
              >
                <Copy size={13} />
                <span>复制 Key</span>
              </button>
              <button onClick={() => setCreatedKeyReveal(null)} className="btn-primary">
                我已确认保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add BYOK Provider Modal */}
      {byokModal && (
        <div className="modal-backdrop" onClick={() => setByokModal(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">添加自定义 BYOK 供应商</h3>
              <button onClick={() => setByokModal(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <input value={byokName} onChange={(e) => setByokName(e.target.value)} placeholder="名称（如 OpenAI Official / DeepSeek）" className="input-field" />
              <select value={byokKind} onChange={(e) => setByokKind(e.target.value)} className="input-field">
                <option value="openai">OpenAI 兼容</option>
                <option value="anthropic">Anthropic 原生</option>
                <option value="gemini">Google Gemini</option>
                <option value="deepseek">DeepSeek</option>
                <option value="custom">自定义网关</option>
              </select>
              <select
                value={byokApiFormat}
                onChange={(e) => setByokApiFormat(e.target.value as 'auto' | 'openai-chat' | 'anthropic' | 'openai-responses')}
                className="input-field"
              >
                <option value="auto">接口协议：自动识别（Claude Code 切 OpenAI/DeepSeek 自动跨协议翻译）</option>
                <option value="openai-chat">强制 OpenAI Chat 协议（Anthropic 请求自动转译）</option>
                <option value="anthropic">强制 Anthropic Messages 协议（OpenAI 请求自动转译）</option>
                <option value="openai-responses">OpenAI Responses 协议</option>
              </select>
              <input value={byokUrl} onChange={(e) => setByokUrl(e.target.value)} placeholder="Base URL（如 https://api.openai.com）" className="input-field font-mono" />
              <input type="password" value={byokKey} onChange={(e) => setByokKey(e.target.value)} placeholder="API Key（安全存入 OS Keychain）" className="input-field font-mono" />
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={byokProbing || !byokUrl.trim() || !byokKey.trim()}
                  onClick={async () => {
                    setByokProbing(true)
                    setByokProbedCount(null)
                    try {
                      const list = await ipc.probeProviderModels({
                        baseUrl: byokUrl.trim(),
                        apiKey: byokKey.trim(),
                        apiFormat: byokApiFormat === 'auto' ? undefined : byokApiFormat,
                      })
                      setByokProbedCount(list.length)
                      onToast(`探测成功：该 Key 可用 ${list.length} 个模型`, 'success')
                    } catch (err) {
                      onToast(String(err), 'error')
                    } finally {
                      setByokProbing(false)
                    }
                  }}
                  className="btn-secondary !h-8 text-[12px]"
                >
                  {byokProbing ? <Loader2 size={12} className="animate-spin" /> : <Radar size={12} />}
                  <span>{byokProbing ? '探测中...' : '探测可用模型'}</span>
                </button>
                {byokProbedCount !== null && (
                  <span className="text-[12px] font-mono num" style={{ color: 'var(--success-text)' }}>
                    已探测到 {byokProbedCount} 个模型
                  </span>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setByokModal(false)} className="btn-secondary">取消</button>
              <button onClick={handleSaveByok} className="btn-primary">保存供应商</button>
            </div>
          </div>
        </div>
      )}

      {/* Unified Key Model Probe & Capability Catalog Modal */}
      <KeyModelCatalogModal
        open={Boolean(catalogTarget)}
        scopeId={catalogTarget?.scopeId || '66code-official'}
        title={catalogTarget?.title || '66code'}
        baseUrl={catalogTarget?.baseUrl}
        apiKey={catalogTarget?.apiKey}
        apiFormat={catalogTarget?.apiFormat}
        onClose={() => setCatalogTarget(null)}
        onToast={onToast}
      />
    </div>
  )
}
