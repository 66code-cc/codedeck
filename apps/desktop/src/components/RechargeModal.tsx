import React, { useEffect, useState } from 'react'
import { ClipboardPaste, CreditCard, Gift, X } from 'lucide-react'
import { ipc, type AuthState } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'

interface RechargeModalProps {
  open: boolean
  auth: AuthState | null
  onClose: () => void
  onRefreshAuth: () => Promise<void>
  onOpenLogin: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const RechargeModal: React.FC<RechargeModalProps> = ({
  open,
  auth,
  onClose,
  onRefreshAuth,
  onOpenLogin,
  onToast,
}) => {
  const { pick } = useI18n()
  const [amount, setAmount] = useState(50)
  const [payMethod, setPayMethod] = useState<'alipay' | 'usdt'>('alipay')
  const [redeemCode, setRedeemCode] = useState('')
  const [pendingTradeNo, setPendingTradeNo] = useState<string | null>(() => {
    try {
      return localStorage.getItem('codedeck_pending_trade_no') || null
    } catch {
      return null
    }
  })

  useEffect(() => {
    try {
      if (pendingTradeNo) localStorage.setItem('codedeck_pending_trade_no', pendingTradeNo)
      else localStorage.removeItem('codedeck_pending_trade_no')
    } catch {
      // ignore
    }
  }, [pendingTradeNo])

  useEffect(() => {
    if (!open || !pendingTradeNo || !auth?.loggedIn) return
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
          onToast(
            pick('充值已自动核验到账，余额已更新！', 'Top-up confirmed! Balance updated.'),
            'success',
          )
        }
      } catch {
        // ignore transient poll error
      }
    }, 4500)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [open, pendingTradeNo, auth?.loggedIn, onRefreshAuth, onToast, pick])

  if (!open) return null

  const handleCreateOrder = async () => {
    try {
      const res = await ipc.create66codeOrder(amount, payMethod)
      const tradeNo = String(res.out_trade_no || '')
      const payUrl = String(
        res.pay_url ||
          res.payment_url ||
          res.checkout_url ||
          `${auth?.webBase || 'https://www.66code.cc'}/wallet`,
      )
      if (tradeNo) setPendingTradeNo(tradeNo)
      await ipc.openExternal(payUrl)
      onToast(
        pick(
          '已在浏览器打开收银台，付款完成后点「核验到账」或等待自动入账',
          'Checkout opened in browser. Click Verify or wait for auto-confirmation.',
        ),
        'info',
      )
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
        onToast(pick('充值已核验到账，余额已更新！', 'Top-up confirmed! Balance updated.'), 'success')
      } else {
        onToast(
          pick(
            `订单 ${pendingTradeNo} 当前状态：${String(res.status || '待支付')}`,
            `Order ${pendingTradeNo} status: ${String(res.status || 'PENDING')}`,
          ),
          'info',
        )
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
      onToast(String(res.message || pick('兑换码核销成功', 'Code redeemed successfully')), 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handlePaste = async () => {
    const text = (await ipc.readClipboard()).trim()
    if (text) {
      setRedeemCode(text)
      onToast(pick('已从剪贴板填入兑换码', 'Pasted code from clipboard'), 'info')
    }
  }

  return (
    <div className="modal-backdrop p-4" onClick={onClose}>
      <div
        className="modal-panel !max-w-[540px] w-full p-5 flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[16px] font-semibold text-fg">
              {pick('余额充值与兑换码', 'Top Up & Redeem Code')}
            </h3>
            <p className="text-[12px] text-fg-secondary mt-0.5">
              {auth?.loggedIn
                ? pick(
                    `当前余额 ¥${Number(auth.user?.balance || 0).toFixed(2)}（¥1 = $1 站内额度，余额不过期）`,
                    `Current balance ¥${Number(auth.user?.balance || 0).toFixed(2)} (¥1 = $1 credit, never expires)`,
                  )
                : pick('登录后即可在线充值或核销兑换码', 'Sign in to 66code to top up or redeem codes')}
            </p>
          </div>
          <button onClick={onClose} className="btn-ghost !h-8 !w-8 !p-0">
            <X size={15} />
          </button>
        </div>

        {!auth?.loggedIn ? (
          <div
            className="rounded-[10px] p-5 text-center flex flex-col items-center gap-3"
            style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
          >
            <p className="text-[13px] text-fg-secondary">
              {pick('当前处于离线 / 自定义 Key 模式，请先登录 66code 账号。', 'You are in offline / BYOK mode. Sign in to 66code first.')}
            </p>
            <button
              onClick={() => {
                onClose()
                onOpenLogin()
              }}
              className="btn-primary"
            >
              {pick('前往登录 66code', 'Sign in to 66code')}
            </button>
          </div>
        ) : (
          <>
            {/* Online Top-Up */}
            <div
              className="rounded-[10px] p-4 flex flex-col gap-3"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2 text-[13.5px] font-semibold text-fg">
                <CreditCard size={15} style={{ color: 'var(--brand)' }} />
                <span>{pick('在线充值', 'Online Top-Up')}</span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[10, 50, 100, 200].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setAmount(v)}
                    className="h-9 rounded-[8px] font-mono num text-[13.5px] font-semibold cursor-pointer"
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
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPayMethod('alipay')}
                  className="h-9 rounded-[8px] text-[12.5px] font-medium cursor-pointer"
                  style={{
                    background: payMethod === 'alipay' ? 'var(--select-bg)' : 'var(--bg-3)',
                    color: payMethod === 'alipay' ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${payMethod === 'alipay' ? 'var(--accent-border)' : 'var(--border-default)'}`,
                  }}
                >
                  {pick('支付宝', 'Alipay')}
                </button>
                <button
                  type="button"
                  onClick={() => setPayMethod('usdt')}
                  className="h-9 rounded-[8px] text-[12.5px] font-medium cursor-pointer"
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
                <button type="button" onClick={handleCreateOrder} className="btn-primary flex-1">
                  {pick(`前往收银台支付 ¥${amount}`, `Checkout ¥${amount}`)}
                </button>
                {pendingTradeNo && (
                  <button type="button" onClick={handleVerifyOrder} className="btn-secondary">
                    {pick('核验到账', 'Verify Payment')}
                  </button>
                )}
              </div>
            </div>

            {/* Redeem Code */}
            <div
              className="rounded-[10px] p-4 flex flex-col gap-3"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2 text-[13.5px] font-semibold text-fg">
                <Gift size={15} style={{ color: 'var(--success-text)' }} />
                <span>{pick('兑换码 / 卡密核销', 'Redeem Voucher Code')}</span>
              </div>
              <div className="flex gap-2">
                <input
                  value={redeemCode}
                  onChange={(e) => setRedeemCode(e.target.value)}
                  placeholder={pick('粘贴 66code 兑换码', 'Paste 66code redeem code')}
                  className="input-field font-mono flex-1"
                />
                <button
                  type="button"
                  onClick={handlePaste}
                  className="btn-secondary"
                  title={pick('从剪贴板填入', 'Paste from clipboard')}
                >
                  <ClipboardPaste size={14} />
                  <span>{pick('粘贴', 'Paste')}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={handleRedeem}
                disabled={!redeemCode.trim()}
                className="btn-primary w-full"
              >
                {pick('立即核销到账', 'Redeem Now')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
