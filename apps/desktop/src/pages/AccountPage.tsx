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
  FlaskConical,
  Play,
  Globe,
  RefreshCw,
  X,
  ClipboardPaste,
} from 'lucide-react'
import { ipc, type AuthState } from '@/lib/ipc'
import { BENCHMARK_QUESTIONS } from '@codedeck/shared/downgrade-bench'
import type {
  ChannelProbeItem,
  PricingModel,
  ProviderConfig,
  SixSixCodeApiKey,
} from '@codedeck/shared/types'

interface AccountPageProps {
  auth: AuthState | null
  providers: ProviderConfig[]
  onRefreshAuth: () => Promise<void>
  onRefreshProviders: () => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const AccountPage: React.FC<AccountPageProps> = ({
  auth,
  providers,
  onRefreshAuth,
  onRefreshProviders,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'keys' | 'recharge' | 'pricing' | 'downgrade' | 'byok'>('keys')
  const [keys, setKeys] = useState<SixSixCodeApiKey[]>([])
  const [pricing, setPricing] = useState<PricingModel[]>([])
  const [channels, setChannels] = useState<ChannelProbeItem[]>([])
  const [priceSearch, setPriceSearch] = useState('')

  // Login modal
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loggingIn, setLoggingIn] = useState(false)

  // New Key modal
  const [newKeyModal, setNewKeyModal] = useState(false)
  const [newKeyName, setNewKeyName] = useState('')
  const [newKeyQuota, setNewKeyQuota] = useState('')
  const [createdKeyReveal, setCreatedKeyReveal] = useState<string | null>(null)

  // Recharge & Redeem
  const [amount, setAmount] = useState(50)
  const [payMethod, setPayMethod] = useState<'alipay' | 'usdt'>('alipay')
  const [pendingTradeNo, setPendingTradeNo] = useState<string | null>(null)
  const [redeemCode, setRedeemCode] = useState('')

  // 8-Question Downgrade Check
  const [benchModel, setBenchModel] = useState('claude-sonnet-5-5')
  const [benchProviderId, setBenchProviderId] = useState('66code-official')
  const [benchResults, setBenchResults] = useState<
    Record<string, { running: boolean; passed?: boolean; latencyMs?: number; answer?: string; error?: string }>
  >({})

  // BYOK form
  const [byokModal, setByokModal] = useState(false)
  const [byokName, setByokName] = useState('')
  const [byokKind, setByokKind] = useState('openai')
  const [byokApiFormat, setByokApiFormat] = useState<'auto' | 'openai-chat' | 'anthropic' | 'openai-responses'>('auto')
  const [byokUrl, setByokUrl] = useState('')
  const [byokKey, setByokKey] = useState('')
  const [usageDash, setUsageDash] = useState<Record<string, unknown> | null>(null)

  const loadAccountData = async () => {
    const [p, ch] = await Promise.all([ipc.get66codePricing(), ipc.get66codeChannelStatus()])
    setPricing(p)
    setChannels(ch)
    if (auth?.loggedIn) {
      const [k, u] = await Promise.all([ipc.list66codeKeys(), ipc.get66codeUsageDashboard()])
      setKeys(k)
      setUsageDash(u)
    } else {
      setKeys([])
      setUsageDash(null)
    }
  }

  useEffect(() => {
    void loadAccountData()
  }, [auth?.loggedIn])

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim() || !password) return
    setLoggingIn(true)
    try {
      await ipc.login66code(email.trim(), password)
      await onRefreshAuth()
      onToast('66code 登录成功', 'success')
      setPassword('')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setLoggingIn(false)
    }
  }

  const handleOAuth = async (provider: 'github' | 'google') => {
    try {
      const url = await ipc.startDesktopOAuth(provider)
      await ipc.openExternal(url)
      onToast(`已在浏览器打开 ${provider.toUpperCase()} 登录，完成后自动回传 CodeDeck`, 'info')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return
    try {
      const created = await ipc.create66codeKey({
        name: newKeyName.trim(),
        quota: newKeyQuota ? Number(newKeyQuota) : undefined,
      })
      setNewKeyModal(false)
      setNewKeyName('')
      setNewKeyQuota('')
      setCreatedKeyReveal(created.key)
      await ipc.selectActive66codeKey(created.id, created.key)
      setKeys(await ipc.list66codeKeys())
      await onRefreshAuth()
      onToast('API Key 创建成功并已设为当前激活 Key', 'success')
    } catch (err) {
      onToast(String(err), 'error')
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

  const runBenchItem = async (qId: string) => {
    const q = BENCHMARK_QUESTIONS.find((x) => x.id === qId)
    if (!q) return
    setBenchResults((prev) => ({ ...prev, [qId]: { running: true } }))
    try {
      const res = await ipc.runDowngradeQuestion({
        providerId: benchProviderId,
        model: benchModel,
        protocol: benchModel.toLowerCase().startsWith('claude') ? 'anthropic' : 'openai-chat',
        prompt: q.prompt,
        maxTokens: q.maxTokens,
      })
      const passed = q.judge(res.answer)
      setBenchResults((prev) => ({
        ...prev,
        [qId]: {
          running: false,
          passed,
          latencyMs: res.latencyMs,
          answer: res.answer.slice(0, 120),
        },
      }))
    } catch (err) {
      setBenchResults((prev) => ({
        ...prev,
        [qId]: { running: false, passed: false, error: String(err) },
      }))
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
                    await onRefreshAuth()
                    onToast('已退出 66code 账号', 'info')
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
            <form onSubmit={handleLogin} className="w-full flex flex-wrap items-end justify-between gap-4">
              <div className="flex-1 min-w-[260px]">
                <h1 className="text-[18px] font-semibold text-fg mb-1">登录 66code 账号（或下方直接使用 BYOK）</h1>
                <p className="text-[12.5px] text-fg-secondary">
                  登录后自动同步 API Key、余额充值、通道探活与 D1 云收藏。服务地区以上游支持范围为准。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="邮箱"
                  className="input-field !w-[190px]"
                  required
                />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="密码"
                  className="input-field !w-[160px]"
                  required
                />
                <button type="submit" disabled={loggingIn} className="btn-primary">
                  {loggingIn ? '登录中...' : '登录'}
                </button>
                <button type="button" onClick={() => void handleOAuth('github')} className="btn-secondary">
                  GitHub
                </button>
                <button type="button" onClick={() => void handleOAuth('google')} className="btn-secondary">
                  Google
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-[9px] w-fit" style={{ background: 'var(--bg-2)' }}>
          {(
            [
              ['keys', 'API Keys', KeyRound],
              ['recharge', '充值与兑换码', CreditCard],
              ['pricing', `模型价目与探活 (${pricing.length})`, Globe],
              ['downgrade', '8 题纯血/降智自测', FlaskConical],
              ['byok', `BYOK 供应商 (${providers.length})`, Plus],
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
                <button onClick={() => void loadAccountData()} className="btn-ghost !h-8 text-[12px]">
                  <RefreshCw size={12} />
                </button>
                <button
                  onClick={() => setNewKeyModal(true)}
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
                return (
                  <div
                    key={k.id}
                    className="p-4 flex flex-wrap items-center justify-between gap-3"
                    style={idx > 0 ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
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
                      </div>
                      <div className="font-mono num text-[12px] text-fg-tertiary mt-1 flex flex-wrap gap-4">
                        <span>{k.key.slice(0, 10)}••••{k.key.slice(-4)}</span>
                        <span>已用 ¥{k.quota_used.toFixed(2)}{k.quota > 0 ? ` / ¥${k.quota}` : '（不限额）'}</span>
                        {k.rate_limit_5h > 0 && <span>5h: ¥{k.usage_5h.toFixed(2)}/¥{k.rate_limit_5h}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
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

        {/* Tab 3: Live Pricing & Channel Health */}
        {subTab === 'pricing' && (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex flex-wrap items-center justify-between gap-2"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">实时公开价目（实付人民币口径 / 1M tokens 或按张）</span>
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
                    <th className="py-2.5 px-4 font-medium">模型 ID</th>
                    <th className="py-2.5 px-3 font-medium">平台</th>
                    <th className="py-2.5 px-3 font-medium text-right">倍率</th>
                    <th className="py-2.5 px-3 font-medium text-right">输入价</th>
                    <th className="py-2.5 px-3 font-medium text-right">输出价 / 按次价</th>
                    <th className="py-2.5 px-4 font-medium text-right">通道状态</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPricing.slice(0, 80).map((m) => {
                    const ch = channels.find((c) => c.covered_models?.includes(m.model) || c.primary_model === m.model)
                    return (
                      <tr key={m.model} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                        <td className="py-2.5 px-4 font-mono text-fg">{m.model}</td>
                        <td className="py-2.5 px-3 text-fg-tertiary">{m.platform}</td>
                        <td className="py-2.5 px-3 text-right font-mono num text-fg-secondary">
                          {m.multiplier != null ? `×${m.multiplier}` : '按次'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono num text-fg">
                          {m.input_price != null ? `¥${m.input_price}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono num text-fg">
                          {m.output_price != null
                            ? `¥${m.output_price}`
                            : m.per_request_price != null
                              ? `¥${m.per_request_price}/次`
                              : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono num text-[11.5px]">
                          {ch ? (
                            <span
                              style={{
                                color:
                                  ch.primary_status === 'operational'
                                    ? 'var(--probe-ok)'
                                    : ch.primary_status === 'degraded'
                                      ? 'var(--probe-warn)'
                                      : 'var(--probe-err)',
                              }}
                            >
                              {ch.primary_latency_ms ? `${ch.primary_latency_ms}ms` : ch.primary_status}
                            </span>
                          ) : (
                            <span className="text-fg-tertiary">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 4: 8-Question Pure-Blood / Downgrade Benchmark */}
        {subTab === 'downgrade' && (
          <div className="flex flex-col gap-4">
            <div className="surface-card p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  value={benchProviderId}
                  onChange={(e) => setBenchProviderId(e.target.value)}
                  className="input-field !w-[200px]"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <input
                  value={benchModel}
                  onChange={(e) => setBenchModel(e.target.value)}
                  className="input-field !w-[220px] font-mono"
                  placeholder="模型名，如 claude-sonnet-5-5"
                />
              </div>
              <button
                onClick={async () => {
                  for (const q of BENCHMARK_QUESTIONS) {
                    await runBenchItem(q.id)
                  }
                  onToast('8 题纯血/降智基准测试全部运行完成', 'success')
                }}
                className="btn-primary"
              >
                <Play size={14} />
                <span>一键跑完 8 题</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {BENCHMARK_QUESTIONS.map((q) => {
                const st = benchResults[q.id]
                return (
                  <div key={q.id} className="surface-card p-4 flex flex-col justify-between gap-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[13.5px] font-semibold text-fg">{q.title}</div>
                        <div className="text-[11.5px] text-fg-tertiary font-mono">{q.source} · 上限 {q.maxTokens} tok</div>
                      </div>
                      <button
                        onClick={() => void runBenchItem(q.id)}
                        disabled={st?.running}
                        className="btn-secondary !h-7 text-[11.5px]"
                      >
                        {st?.running ? '评测中...' : '单题点测'}
                      </button>
                    </div>
                    <div className="text-[12px] text-fg-secondary">判定标准：{q.criteria}</div>
                    {st && !st.running && (
                      <div
                        className="p-2 rounded-[7px] font-mono text-[11.5px] num"
                        style={{
                          background: st.passed ? 'var(--success-soft)' : 'var(--danger-soft)',
                          color: st.passed ? 'var(--success-text)' : 'var(--danger-text)',
                        }}
                      >
                        {st.passed ? `✅ PASS (${st.latencyMs}ms)` : `❌ FAIL`} · {st.error || st.answer}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Tab 5: BYOK Providers */}
        {subTab === 'byok' && (
          <div className="surface-card overflow-hidden">
            <div
              className="px-4 py-3 flex items-center justify-between"
              style={{ borderBottom: '1px solid var(--border-subtle)' }}
            >
              <span className="text-[13.5px] font-semibold text-fg">
                多供应商密钥保险库（OS Keychain 加密存储，66code 与任意官方/中转站自由混用）
              </span>
              <button onClick={() => setByokModal(true)} className="btn-primary !h-8 text-[12px]">
                <Plus size={13} />
                <span>添加 BYOK 供应商</span>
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
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Create Key Modal */}
      {newKeyModal && (
        <div className="modal-backdrop" onClick={() => setNewKeyModal(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-semibold text-fg">新建 66code API Key</h3>
              <button onClick={() => setNewKeyModal(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <input
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Key 名称，如 Claude Code 工作主力"
                className="input-field"
              />
              <input
                type="number"
                value={newKeyQuota}
                onChange={(e) => setNewKeyQuota(e.target.value)}
                placeholder="额度上限（可选，留空为不限）"
                className="input-field font-mono num"
              />
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setNewKeyModal(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleCreateKey} className="btn-primary">
                创建并激活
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
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setByokModal(false)} className="btn-secondary">取消</button>
              <button onClick={handleSaveByok} className="btn-primary">保存供应商</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
