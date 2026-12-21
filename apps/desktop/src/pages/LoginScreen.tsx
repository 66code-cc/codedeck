import React, { useState } from 'react'
import { KeyRound, ArrowRight, Sun, Moon, Github, Globe, ShieldCheck } from 'lucide-react'
import { BrandMark } from '@/components/BrandMark'
import { ipc } from '@/lib/ipc'

interface LoginScreenProps {
  theme: 'dark' | 'light'
  onToggleTheme: () => void
  onComplete: () => Promise<void>
  onSkip: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onComplete,
  onSkip,
  onToast,
}) => {
  const [mode, setMode] = useState<'66code' | 'custom'>('66code')

  // 66code email login
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Custom Key + Base URL login
  const [customName, setCustomName] = useState('自定义接口')
  const [customBaseUrl, setCustomBaseUrl] = useState('https://api.66code.cc/v1')
  const [customApiKey, setCustomApiKey] = useState('')

  const handle66codeLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim() || !password) {
      onToast('请输入邮箱和密码', 'error')
      return
    }
    setSubmitting(true)
    try {
      await ipc.login66code(email.trim(), password)
      // Try auto-selecting first active 66code key so the user doesn't have to copy keys manually
      try {
        const keys = await ipc.list66codeKeys()
        const active = keys.find((k) => k.status === 'active') || keys[0]
        if (active?.key) {
          await ipc.selectActive66codeKey(active.id, active.key)
        }
      } catch {
        // non-blocking
      }
      onToast('欢迎回来，已连接 66code', 'success')
      await onComplete()
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleOAuth = async (provider: 'github' | 'google') => {
    try {
      const url = await ipc.startDesktopOAuth(provider)
      await ipc.openExternal(url)
      onToast(`已在浏览器打开 ${provider === 'github' ? 'GitHub' : 'Google'} 登录，授权后自动进入`, 'info')
    } catch (err) {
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
        <button onClick={onToggleTheme} className="btn-ghost !h-8 text-[12px]">
          {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          <span>{theme === 'dark' ? '浅色' : '深色'}</span>
        </button>
      </header>

      {/* Spacious centered login stage */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-6 pb-10">
        <div className="w-full max-w-[440px] flex flex-col items-center step-stage-enter">
          <div className="mb-3">
            <BrandMark size={44} />
          </div>
          <h1 className="text-[26px] font-semibold tracking-tight text-fg text-center">
            欢迎使用 CodeDeck
          </h1>
          <p className="text-[13.5px] text-fg-secondary text-center mt-1.5">
            连接账号或填入密钥，一键启动你的全部 AI 工具
          </p>

          {/* Clean Mode Segmented Switcher */}
          <div
            className="mt-7 w-full grid grid-cols-2 p-1 rounded-[12px]"
            style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
          >
            <button
              type="button"
              onClick={() => setMode('66code')}
              className="h-9 rounded-[9px] text-[13px] font-medium cursor-pointer transition-all"
              style={{
                background: mode === '66code' ? 'var(--bg-4)' : 'transparent',
                color: mode === '66code' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              66code 账号登录
            </button>
            <button
              type="button"
              onClick={() => setMode('custom')}
              className="h-9 rounded-[9px] text-[13px] font-medium cursor-pointer transition-all"
              style={{
                background: mode === 'custom' ? 'var(--bg-4)' : 'transparent',
                color: mode === 'custom' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              自定义 Key + Base URL
            </button>
          </div>

          {/* Active Login Form Card */}
          <div
            key={mode}
            className="mt-4 w-full surface-card p-6 step-stage-enter"
            style={{ borderRadius: '16px' }}
          >
            {mode === '66code' ? (
              <form onSubmit={handle66codeLogin} className="flex flex-col gap-3.5">
                <div>
                  <label className="text-[12px] text-fg-secondary block mb-1.5">邮箱</label>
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
                  <label className="text-[12px] text-fg-secondary block mb-1.5">密码</label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="输入 66code 登录密码"
                    className="input-field !h-10"
                  />
                </div>
                <button type="submit" disabled={submitting} className="btn-primary !h-10 w-full mt-1">
                  <span>{submitting ? '正在登录...' : '登录 66code'}</span>
                  <ArrowRight size={15} />
                </button>

                <div className="flex items-center gap-3 my-1">
                  <div className="h-px flex-1" style={{ background: 'var(--border-subtle)' }} />
                  <span className="text-[11.5px] text-fg-tertiary">或第三方一键登录</span>
                  <div className="h-px flex-1" style={{ background: 'var(--border-subtle)' }} />
                </div>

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
