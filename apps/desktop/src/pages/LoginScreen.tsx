import React, { useEffect, useState } from 'react'
import { KeyRound, ArrowRight, Sun, Moon, Github, Globe, ShieldCheck, ArrowLeft, Loader2, MessageSquareWarning } from 'lucide-react'
import { BrandMark } from '@/components/BrandMark'
import { ipc } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import type { SixSixCodeUser } from '@codedeck/shared/types'

interface LoginScreenProps {
  theme: 'dark' | 'light'
  onToggleTheme: () => void
  onOpenFeedback: () => void
  onComplete: (loginUser?: SixSixCodeUser) => Promise<void>
  onSkip: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onOpenFeedback,
  onComplete,
  onSkip,
  onToast,
}) => {
  const { pick } = useI18n()
  const [mode, setMode] = useState<'66code' | 'custom'>('66code')

  // 66code email + 2FA login
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [twoFaTempToken, setTwoFaTempToken] = useState<string | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [oauthWaiting, setOauthWaiting] = useState<'github' | 'google' | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Custom Key + Base URL login
  const [customName, setCustomName] = useState('自定义接口')
  const [customBaseUrl, setCustomBaseUrl] = useState('https://api.66code.cc/v1')
  const [customApiKey, setCustomApiKey] = useState('')

  const finish66codeLogin = async (loginUser?: SixSixCodeUser) => {
    // Transition immediately into the workspace while binding (or auto-creating) a usable 66code key!
    void (async () => {
      try {
        const keys = await ipc.list66codeKeys()
        let active = keys.find((k) => k.status === 'active' && k.key) || keys.find((k) => k.key)
        if (!active) {
          // Auto-provision a default key so 1-click tool launch works out of the box!
          const created = await ipc.create66codeKey({ name: 'CodeDeck 自动生成' })
          if (created?.id && created?.key) {
            active = created
          }
        }
        if (active?.key) {
          await ipc.selectActive66codeKey(active.id, active.key)
          window.dispatchEvent(new CustomEvent('codedeck:auth-updated'))
          onToast('已登录 66code 并自动绑定可用 Key，点击工具即可配好直用', 'success')
        } else {
          onToast('登录成功！请前往「账号与充值」选择一个可用 API Key', 'info')
        }
      } catch {
        onToast('欢迎回来，已连接 66code', 'success')
      }
    })()
    await onComplete(loginUser)
  }

  // P1-3: Listen for Rust loopback OAuth callback event AND re-check on window focus
  useEffect(() => {
    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<{ ok: boolean; provider: string; error?: string }>('auth:oauth-complete', async (ev) => {
        setOauthWaiting(null)
        if (ev.ok) {
          await finish66codeLogin()
        } else {
          onToast(ev.error || '第三方登录未完成，请重试', 'error')
        }
      })
      .then((fn) => {
        unlisten = fn
      })

    const checkOnReturn = async () => {
      if (!oauthWaiting) return
      try {
        const st = await ipc.getAuthState()
        if (st.loggedIn) {
          setOauthWaiting(null)
          await finish66codeLogin()
        }
      } catch {
        // ignore
      }
    }
    const onFocus = () => void checkOnReturn()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkOnReturn()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (unlisten) unlisten()
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [oauthWaiting])

  const handle66codeLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim() || !password) {
      onToast('请输入邮箱和密码', 'error')
      return
    }
    setSubmitting(true)
    try {
      const res = await ipc.login66code(email.trim(), password)
      if (res?.requires_2fa === true && typeof res.temp_token === 'string' && res.temp_token) {
        setTwoFaTempToken(res.temp_token)
        setTotpCode('')
        onToast('账号已开启两步验证，请输入 6 位动态验证码', 'info')
        return
      }
      await finish66codeLogin((res?.user as SixSixCodeUser | undefined) || undefined)
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const handle2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!twoFaTempToken || !totpCode.trim()) {
      onToast('请输入 6 位两步验证码', 'error')
      return
    }
    setSubmitting(true)
    try {
      const res = await ipc.login66code2fa(twoFaTempToken, totpCode.trim())
      setTwoFaTempToken(null)
      setTotpCode('')
      await finish66codeLogin((res?.user as SixSixCodeUser | undefined) || undefined)
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleOAuth = async (provider: 'github' | 'google') => {
    try {
      setOauthWaiting(provider)
      const url = await ipc.startDesktopOAuth(provider)
      await ipc.openExternal(url)
      onToast(`已在浏览器打开 ${provider === 'github' ? 'GitHub' : 'Google'} 登录，授权后自动进入`, 'info')
    } catch (err) {
      setOauthWaiting(null)
      onToast(String(err), 'error')
    }
  }

  const handleCustomKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customBaseUrl.trim() || !customApiKey.trim()) {
      onToast('请填写接口地址（Base URL）和 API Key', 'error')
      return
    }
    setSubmitting(true)
    try {
      const url = customBaseUrl.trim().replace(/\/$/, '')
      const isAnthropic = url.includes('anthropic') || customApiKey.trim().startsWith('sk-ant-')
      await ipc.saveProvider({
        id: 'custom-primary',
        name: customName.trim() || '自定义接口',
        kind: isAnthropic ? 'anthropic' : 'openai',
        apiFormat: 'auto',
        baseUrl: url,
        apiKey: customApiKey.trim(),
        priority: 1,
      })
      onToast('密钥已安全保存至系统钥匙串', 'success')
      await onComplete()
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="ambient-backdrop h-full w-full flex flex-col bg-surface-0 text-fg select-none">
      {/* Minimal top bar */}
      <header className="relative z-10 h-14 px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <BrandMark size={24} />
          <span className="text-[14px] font-semibold tracking-tight text-fg">CodeDeck</span>
          <span className="text-[11.5px] text-fg-tertiary">by 66code</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={onOpenFeedback} className="btn-ghost !h-8 text-[12px]">
            <MessageSquareWarning size={14} style={{ color: 'var(--brand)' }} />
            <span>{pick('问题反馈', 'Feedback')}</span>
          </button>
          <button onClick={onToggleTheme} className="btn-ghost !h-8 text-[12px]">
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            <span>{theme === 'dark' ? pick('浅色', 'Light') : pick('深色', 'Dark')}</span>
          </button>
        </div>
      </header>

      {/* Spacious centered login stage */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-6 pb-10">
        <div className="w-full max-w-[440px] flex flex-col items-center step-stage-enter">
          <div className="mb-3">
            <BrandMark size={44} />
          </div>
          <h1 className="text-[26px] font-semibold tracking-tight text-fg text-center">
            {pick('欢迎使用 CodeDeck', 'Welcome to CodeDeck')}
          </h1>
          <p className="text-[13.5px] text-fg-secondary text-center mt-1.5">
            {pick('连接账号或填入密钥，一键启动你的全部 AI 工具', 'Connect your account or API key to launch all AI tools in one click')}
          </p>

          {/* Clean Mode Segmented Switcher */}
          <div
            className="mt-7 w-full grid grid-cols-2 p-1 rounded-[12px]"
            style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
          >
            <button
              type="button"
              onClick={() => {
                setMode('66code')
                setTwoFaTempToken(null)
              }}
              className="h-9 rounded-[9px] text-[13px] font-medium cursor-pointer transition-all"
              style={{
                background: mode === '66code' ? 'var(--bg-4)' : 'transparent',
                color: mode === '66code' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              {pick('66code 账号登录', '66code Account')}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('custom')
                setTwoFaTempToken(null)
              }}
              className="h-9 rounded-[9px] text-[13px] font-medium cursor-pointer transition-all"
              style={{
                background: mode === 'custom' ? 'var(--bg-4)' : 'transparent',
                color: mode === 'custom' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              {pick('自定义 Key + Base URL', 'Custom Key + URL')}
            </button>
          </div>

          {/* Active Login Form Card */}
          <div
            key={`${mode}-${twoFaTempToken ? '2fa' : 'base'}`}
            className="mt-4 w-full surface-card p-6 step-stage-enter"
            style={{ borderRadius: '16px' }}
          >
            {mode === '66code' ? (
              twoFaTempToken ? (
                <form onSubmit={handle2faSubmit} className="flex flex-col gap-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] font-semibold text-fg">两步验证（2FA）</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTwoFaTempToken(null)
                        setTotpCode('')
                      }}
                      className="btn-ghost !h-7 !px-2 text-[12px]"
                    >
                      <ArrowLeft size={12} />
                      <span>返回</span>
                    </button>
                  </div>
                  <p className="text-[12.5px] text-fg-secondary">
                    请输入验证器 App 中显示的 6 位动态验证码以完成登录。
                  </p>
                  <div>
                    <label className="text-[12px] text-fg-secondary block mb-1.5">动态验证码</label>
                    <input
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\s+/g, ''))}
                      placeholder="输入 6 位数字验证码"
                      inputMode="numeric"
                      autoFocus
                      maxLength={8}
                      className="input-field !h-10 font-mono text-center tracking-[0.25em] text-[16px] num"
                    />
                  </div>
                  <button type="submit" disabled={submitting} className="btn-primary !h-10 w-full mt-1">
                    <span>{submitting ? '正在验证...' : '验证并登录'}</span>
                    <ArrowRight size={15} />
                  </button>
                </form>
              ) : (
                <form onSubmit={handle66codeLogin} className="flex flex-col gap-3.5">
                  <div>
                    <label className="text-[12px] text-fg-secondary block mb-1.5">{pick('邮箱', 'Email')}</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@example.com"
                      autoFocus
                      className="input-field !h-10"
                    />
                  </div>
                  <div>
                    <label className="text-[12px] text-fg-secondary block mb-1.5">{pick('密码', 'Password')}</label>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={pick('输入 66code 登录密码', 'Enter your 66code password')}
                      className="input-field !h-10"
                    />
                  </div>
                  <button type="submit" disabled={submitting} className="btn-primary !h-10 w-full mt-1">
                    <span>{submitting ? pick('正在登录...', 'Signing in...') : pick('登录 66code', 'Sign in to 66code')}</span>
                    <ArrowRight size={15} />
                  </button>

                  <div className="flex items-center gap-3 my-1">
                    <div className="h-px flex-1" style={{ background: 'var(--border-subtle)' }} />
                    <span className="text-[11.5px] text-fg-tertiary">{pick('或第三方一键登录', 'Or continue with')}</span>
                    <div className="h-px flex-1" style={{ background: 'var(--border-subtle)' }} />
                  </div>

                  {oauthWaiting && (
                    <div
                      className="px-3 py-2 rounded-[9px] flex items-center justify-between text-[12px]"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                    >
                      <span className="flex items-center gap-2">
                        <Loader2 size={13} className="animate-spin" />
                        等待浏览器完成 {oauthWaiting === 'github' ? 'GitHub' : 'Google'} 授权...
                      </span>
                      <button
                        type="button"
                        onClick={() => setOauthWaiting(null)}
                        className="underline cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleOAuth('github')}
                      className="btn-secondary !h-9"
                    >
                      <Github size={14} />
                      <span>GitHub</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOAuth('google')}
                      className="btn-secondary !h-9"
                    >
                      <Globe size={14} />
                      <span>Google</span>
                    </button>
                  </div>

                  <div className="text-center text-[12px] text-fg-tertiary mt-1">
                    还没有 66code 账号？
                    <button
                      type="button"
                      onClick={() => void ipc.openExternal('https://www.66code.cc/register')}
                      className="ml-1 cursor-pointer hover:underline"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      前往官网注册
                    </button>
                  </div>
                </form>
              )
            ) : (
              <form onSubmit={handleCustomKeySubmit} className="flex flex-col gap-3.5">
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1.5">接口地址（Base URL）</label>
                  <input
                    value={customBaseUrl}
                    onChange={(e) => setCustomBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    autoFocus
                    className="input-field !h-10 font-mono text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1.5">API Key</label>
                  <input
                    type="password"
                    value={customApiKey}
                    onChange={(e) => setCustomApiKey(e.target.value)}
                    placeholder="sk-..."
                    className="input-field !h-10 font-mono text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1.5">备注名称（可选）</label>
                  <input
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="如 OpenAI / Anthropic / 自建中转"
                    className="input-field !h-10"
                  />
                </div>
                <button type="submit" disabled={submitting} className="btn-primary !h-10 w-full mt-1">
                  <KeyRound size={14} />
                  <span>{submitting ? '正在保存...' : '保存密钥并开始'}</span>
                </button>
              </form>
            )}
          </div>

          <div className="mt-5 flex items-center justify-between w-full px-1 text-[12px] text-fg-tertiary">
            <span className="flex items-center gap-1.5">
              <ShieldCheck size={13} style={{ color: 'var(--success-text)' }} />
              密钥仅加密存储在你的本机
            </span>
            <button
              type="button"
              onClick={onSkip}
              className="hover:text-fg transition-colors cursor-pointer"
            >
              先跳过浏览 →
            </button>
          </div>
        </div>
      </main>
    </div>
  )
}
