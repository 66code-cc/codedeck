import React, { useState } from 'react'
import { AlertTriangle, Wrench, Sparkles, X, ShieldCheck } from 'lucide-react'
import type { ProtocolDiagnosticEvent } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'

interface ProtocolIncidentBannerProps {
  incidents: ProtocolDiagnosticEvent[]
  onRepairAndRetry: (incidentId: string) => Promise<void>
  onStartCleanSession: (incidentId: string) => Promise<void>
  onDismiss: (incidentId: string) => Promise<void>
}

export function getIncidentTitleZh(ev: ProtocolDiagnosticEvent): string {
  switch (ev.errorKind) {
    case 'missing_call_id':
      return '检测到缺失或无效 call_id 的工具输出，已停止自动重试'
    case 'model_not_found':
      return '请求的模型名不可用或大小写不匹配，已停止自动重试'
    case 'invalid_request':
      return '请求参数不符合接口协议，已停止自动重试'
    case 'orphan_output':
      return '发送前已拦截孤儿工具输出（建议确认是否清理本地历史）'
    case 'context_injection':
      return '已自动将无 call_id 的上下文注入转为普通用户消息'
    case 'model_case_drift':
      return '已按服务端 /v1/models 规范修正模型名大小写'
    default:
      return '检测到协议完整性异常，已拦截盲目重试'
  }
}

export const ProtocolIncidentBanner: React.FC<ProtocolIncidentBannerProps> = ({
  incidents,
  onRepairAndRetry,
  onStartCleanSession,
  onDismiss,
}) => {
  const { pick } = useI18n()
  const [busyAction, setBusyAction] = useState<'repair' | 'handoff' | 'dismiss' | null>(null)
  const [confirmCleanup, setConfirmCleanup] = useState(false)

  if (!incidents.length) return null
  const active = incidents[0]

  const isBreaker = active.eventKind === 'http_400_breaker'
  const statusColor = isBreaker ? 'var(--probe-err)' : 'var(--probe-warn)'
  const softBg = isBreaker ? 'var(--danger-soft)' : 'var(--warning-soft)'
  const borderColor = isBreaker ? 'var(--danger-border)' : 'var(--warning)'

  const handleRepair = async () => {
    if (!confirmCleanup) {
      setConfirmCleanup(true)
      return
    }
    setBusyAction('repair')
    try {
      await onRepairAndRetry(active.id)
      setConfirmCleanup(false)
    } finally {
      setBusyAction(null)
    }
  }

  const handleHandoff = async () => {
    setBusyAction('handoff')
    try {
      await onStartCleanSession(active.id)
      setConfirmCleanup(false)
    } finally {
      setBusyAction(null)
    }
  }

  const handleDismiss = async () => {
    setBusyAction('dismiss')
    try {
      await onDismiss(active.id)
      setConfirmCleanup(false)
    } finally {
      setBusyAction(null)
    }
  }

  const bodyKb = active.bodyBytes > 0 ? `${(active.bodyBytes / 1024).toFixed(1)} KB` : null

  return (
    <div
      className="surface-card p-4 flex flex-col gap-3"
      style={{ background: softBg, borderColor }}
      role="alert"
      data-testid="protocol-incident-banner"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" style={{ color: statusColor }} />
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-fg flex flex-wrap items-center gap-2">
              <span>{getIncidentTitleZh(active)}</span>
              {incidents.length > 1 && (
                <span
                  className="badge-pill num font-mono text-[10.5px]"
                  style={{ background: 'var(--bg-2)', color: 'var(--text-secondary)' }}
                >
                  +{incidents.length - 1}
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-fg-secondary mt-1 leading-5">
              {active.summaryZh}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleDismiss()}
          disabled={busyAction !== null}
          className="btn-ghost !h-7 !w-7 !p-0 shrink-0"
          title={pick('暂不处理', 'Dismiss')}
        >
          <X size={14} />
        </button>
      </div>

      {/* Strictly redacted structural metadata only (zero prompt/output text) */}
      <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-mono num text-fg-tertiary">
        <span className="px-2 py-0.5 rounded-[6px]" style={{ background: 'var(--bg-2)' }}>
          {active.agentId} · {active.clientUa}
        </span>
        <span className="px-2 py-0.5 rounded-[6px]" style={{ background: 'var(--bg-2)' }}>
          input_len: {active.inputLen}
        </span>
        {bodyKb && (
          <span className="px-2 py-0.5 rounded-[6px]" style={{ background: 'var(--bg-2)' }}>
            body: {bodyKb}
          </span>
        )}
        <span className="px-2 py-0.5 rounded-[6px]" style={{ background: 'var(--bg-2)' }}>
          {pick(`自动重试: ${active.retryCount}`, `retries: ${active.retryCount}`)}
        </span>
        {active.justCompacted && (
          <span
            className="px-2 py-0.5 rounded-[6px]"
            style={{ background: 'var(--bg-2)', color: 'var(--warning-text)' }}
          >
            {pick('刚刚发生上下文压缩', 'Post-compact drop detected')}
          </span>
        )}
      </div>

      {confirmCleanup && (
        <div
          className="px-3 py-2 rounded-[8px] flex items-center gap-2 text-[12px]"
          style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
        >
          <ShieldCheck size={14} style={{ color: 'var(--success-text)' }} />
          <span className="text-fg-secondary">
            {pick(
              '确认清理本地 Codex 会话 JSONL 中的异常工具输出？清理前会自动生成 .bak-codedeck 备份，健康的配对调用会完整保留。',
              'Confirm cleaning invalid tool outputs in local Codex JSONL history? A .bak-codedeck backup will be created first.',
            )}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void handleRepair()}
          disabled={busyAction !== null}
          className="btn-primary !h-8 text-[12.5px]"
        >
          <Wrench size={13} />
          <span>
            {busyAction === 'repair'
              ? pick('正在备份并清理...', 'Backing up & repairing...')
              : confirmCleanup
                ? pick('确认备份并清理异常历史', 'Confirm Backup & Clean')
                : pick('一键清理异常历史并重试', 'Clean History & Retry')}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void handleHandoff()}
          disabled={busyAction !== null}
          className="btn-secondary !h-8 text-[12.5px]"
        >
          <Sparkles size={13} />
          <span>
            {busyAction === 'handoff'
              ? pick('正在提取摘要...', 'Building summary...')
              : pick('保留摘要新开会话', 'New Session with Summary')}
          </span>
        </button>

        {confirmCleanup && (
          <button
            type="button"
            onClick={() => setConfirmCleanup(false)}
            className="btn-ghost !h-8 text-[12px]"
          >
            {pick('取消', 'Cancel')}
          </button>
        )}
      </div>
    </div>
  )
}
