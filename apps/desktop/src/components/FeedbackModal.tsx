import React, { useState } from 'react'
import { Bug, Lightbulb, HelpCircle, Send, X, ShieldCheck, CheckCircle2, ExternalLink } from 'lucide-react'
import { ipc, type AuthState } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'

interface FeedbackModalProps {
  open: boolean
  currentPage: string
  auth: AuthState | null
  onClose: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const APP_VERSION = '0.1.13'

export const FeedbackModal: React.FC<FeedbackModalProps> = ({
  open,
  currentPage,
  auth,
  onClose,
  onToast,
}) => {
  const { pick } = useI18n()
  const [category, setCategory] = useState<'bug' | 'feature' | 'question'>('bug')
  const [description, setDescription] = useState('')
  const [contact, setContact] = useState('')
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [submittedTicket, setSubmittedTicket] = useState<string | null>(null)

  if (!open) return null

  const osSummary =
    typeof navigator !== 'undefined'
      ? `${navigator.platform || 'Desktop'} · ${navigator.language || 'zh-CN'}`
      : 'Desktop'

  const handleClose = () => {
    setSubmittedTicket(null)
    onClose()
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (description.trim().length < 4) {
      onToast('请至少输入 4 个字的问题描述', 'error')
      return
    }
    setSubmitting(true)
    try {
      const res = await ipc.submitUserFeedback({
        category,
        description: description.trim(),
        contact: contact.trim() || auth?.user?.email || '',
        appVersion: APP_VERSION,
        osInfo: includeDiagnostics ? osSummary : '',
        currentPage: includeDiagnostics ? currentPage : '',
        diagnostics: includeDiagnostics
          ? {
              appVersion: APP_VERSION,
              page: currentPage,
              platform: navigator.platform,
              loggedIn: Boolean(auth?.loggedIn),
              viewport: `${window.innerWidth}x${window.innerHeight}`,
            }
          : {},
      })
      // P2-2: Require a real verified ticketCode before confirming submission or clearing user draft!
      if (!res.ok || !res.ticketCode) {
        onToast(res.message || '未能确认反馈已送达，请保留草稿稍后重试', 'error')
        return
      }
      setSubmittedTicket(res.ticketCode)
      setDescription('')
      onToast(res.message || '问题反馈已提交给运营团队', 'success')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const categories = [
    { id: 'bug' as const, label: pick('Bug 报错', 'Bug Report'), icon: Bug },
    { id: 'feature' as const, label: pick('功能建议', 'Feature Request'), icon: Lightbulb },
    { id: 'question' as const, label: pick('使用咨询', 'Question'), icon: HelpCircle },
  ]

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal-panel p-5 max-w-[500px] step-stage-enter"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2">
            <span
              className="w-7 h-7 rounded-[8px] flex items-center justify-center"
              style={{ background: 'var(--select-bg)', color: 'var(--brand)' }}
            >
              <Bug size={14} />
            </span>
            <div>
              <h3 className="text-[15px] font-semibold text-fg leading-tight">
                {pick('问题反馈', 'Report an Issue')}
              </h3>
              <p className="text-[11.5px] text-fg-tertiary">
                {pick('直达 66code 运营与研发团队，无需跳转外部网页', 'Sent directly to the 66code team')}
              </p>
            </div>
          </div>
          <button onClick={handleClose} className="btn-ghost !h-7 !w-7 !p-0" aria-label={pick('关闭', 'Close')}>
            <X size={15} />
          </button>
        </div>

        {submittedTicket ? (
          <div className="py-6 flex flex-col items-center text-center gap-3">
            <div
              className="w-11 h-11 rounded-full flex items-center justify-center"
              style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
            >
              <CheckCircle2 size={22} />
            </div>
            <div>
              <div className="text-[16px] font-semibold text-fg">已收到你的反馈</div>
              <div className="text-[12.5px] text-fg-secondary mt-1">
                工单编号 <span className="font-mono font-semibold text-fg">{submittedTicket}</span>，运营团队会尽快排查处理。
              </div>
            </div>
            <div className="flex items-center gap-2 mt-2">
              <button
                type="button"
                onClick={() => setSubmittedTicket(null)}
                className="btn-secondary !h-8 text-[12.5px]"
              >
                继续反馈其它问题
              </button>
              <button type="button" onClick={handleClose} className="btn-primary !h-8 text-[12.5px]">
                完成
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            {/* Category pills */}
            <div className="grid grid-cols-3 gap-2">
              {categories.map((c) => {
                const Icon = c.icon
                const active = category === c.id
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(c.id)}
                    className="h-9 rounded-[9px] text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    style={{
                      background: active ? 'var(--select-bg)' : 'var(--bg-2)',
                      color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                      border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                    }}
                  >
                    <Icon size={13} />
                    <span>{c.label}</span>
                  </button>
                )
              })}
            </div>

            <div>
              <label className="text-[12px] text-fg-secondary block mb-1.5">
                {pick('遇到的问题或建议', 'Description')} <span style={{ color: 'var(--danger-text)' }}>*</span>
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={4}
                autoFocus
                placeholder={pick(
                  '请描述你做了什么操作、期望结果和实际提示...',
                  'Describe what happened, expected behavior, and any error message...',
                )}
                className="input-field !h-auto py-2.5 text-[12.5px] leading-relaxed"
              />
            </div>

            <div>
              <label className="text-[12px] text-fg-secondary block mb-1.5">
                {pick('联系方式（可选，方便运营回访）', 'Contact (optional)')}
              </label>
              <input
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder={
                  auth?.user?.email
                    ? pick(`默认关联当前账号：${auth.user.email}`, `Default: ${auth.user.email}`)
                    : pick('邮箱 / 微信 / QQ', 'Email or handle')
                }
                className="input-field !h-9 text-[12.5px]"
              />
            </div>

            <label
              className="flex items-start gap-2.5 p-2.5 rounded-[9px] cursor-pointer text-[12px] text-fg-secondary"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
            >
              <input
                type="checkbox"
                checked={includeDiagnostics}
                onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                className="mt-0.5 accent-[var(--brand)]"
              />
              <div className="min-w-0">
                <div className="text-fg font-medium">
                  {pick(
                    `附带基础环境信息（v${APP_VERSION} · 页面 ${currentPage}）`,
                    `Include basic diagnostics (v${APP_VERSION} · ${currentPage})`,
                  )}
                </div>
                <div className="text-[11px] text-fg-tertiary mt-0.5 flex items-center gap-1">
                  <ShieldCheck size={11} style={{ color: 'var(--success-text)' }} />
                  {pick('绝不包含任何 API Key、对话内容或本地隐私配置', 'Never includes API keys, transcripts, or secrets')}
                </div>
              </div>
            </label>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => void ipc.openExternal('https://github.com/66code-cc/codedeck/issues/new')}
                className="btn-ghost !h-8 !px-2 text-[12px]"
              >
                <ExternalLink size={12} />
                <span>GitHub Issue</span>
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={handleClose} className="btn-secondary !h-9">
                  {pick('取消', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting || description.trim().length < 4}
                  className="btn-primary !h-9"
                >
                  <Send size={13} />
                  <span>{submitting ? pick('提交中...', 'Sending...') : pick('提交反馈', 'Submit')}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
