import React from 'react'
import { AlertTriangle, RotateCcw, X } from 'lucide-react'
import type { CodexOwnershipStatus } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'

interface CodexExternalGuardModalProps {
  status: CodexOwnershipStatus | null
  busy?: boolean
  onConfirmTakeover: () => void
  onCleanResidualsOnly?: () => void
  onCancel: () => void
}

export const CodexExternalGuardModal: React.FC<CodexExternalGuardModalProps> = ({
  status,
  busy,
  onConfirmTakeover,
  onCleanResidualsOnly,
  onCancel,
}) => {
  const { pick } = useI18n()
  if (!status) return null

  const providerLabel =
    status.currentProviderName || status.currentProviderId || pick('外部服务商', 'External Provider')
  const hasResiduals = status.hasCodedeckCatalogRef || status.codedeckResidualProviders.length > 0

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="modal-panel p-5 max-w-[460px] w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
              style={{ background: 'var(--warning-soft)', color: 'var(--warning-text)' }}
            >
              <AlertTriangle size={16} />
            </span>
            <div>
              <h3 className="text-[15px] font-semibold text-fg">
                {pick('检测到 Codex 正由其他工具管理', 'External Codex Configuration Detected')}
              </h3>
              <p className="text-[12px] text-fg-secondary mt-0.5">
                {pick('为避免静默覆盖外部配置，请确认操作', 'Confirm before switching Codex away from another manager')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="btn-ghost !h-7 !w-7 !p-0 shrink-0"
            aria-label={pick('关闭', 'Close')}
          >
            <X size={15} />
          </button>
        </div>

        <div
          className="mt-4 p-3.5 rounded-[10px] flex flex-col gap-1.5 text-[12.5px]"
          style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-tertiary">{pick('当前服务商', 'Active Provider')}</span>
            <span className="font-medium text-fg truncate">
              {providerLabel}
              {status.currentProviderId && status.currentProviderId !== providerLabel
                ? ` (${status.currentProviderId})`
                : ''}
            </span>
          </div>
          {status.currentBaseUrl && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-fg-tertiary">{pick('接口地址', 'Endpoint')}</span>
              <span className="font-mono text-[11.5px] text-fg-secondary truncate">
                {status.currentBaseUrl}
              </span>
            </div>
          )}
          {status.currentModel && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-fg-tertiary">{pick('当前模型', 'Model')}</span>
              <span className="font-mono text-[11.5px] text-fg-secondary truncate">
                {status.currentModel}
              </span>
            </div>
          )}
        </div>

        <p className="mt-3 text-[12px] leading-relaxed text-fg-secondary">
          {pick(
            '继续切换将先记录当前配置作为基线，再由 CodeDeck 接管；退出 CodeDeck（或点击恢复原生配置）时会自动还原，不留残留。',
            'Continuing records this external config as baseline before CodeDeck takes over, and restores it cleanly when CodeDeck exits.',
          )}
        </p>

        {hasResiduals && onCleanResidualsOnly && (
          <div
            className="mt-3 px-3 py-2.5 rounded-[9px] flex items-center justify-between gap-3 text-[12px]"
            style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}
          >
            <span className="text-fg-secondary">
              {pick(
                '检测到残留的 CodeDeck 模型目录或节点，可能影响外部工具的模型列表',
                'Stale CodeDeck model catalog/entries detected in config.toml',
              )}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={onCleanResidualsOnly}
              className="btn-secondary !h-7 !px-2.5 text-[11.5px] shrink-0"
            >
              <RotateCcw size={11} />
              <span>{pick('仅清残留', 'Clean Only')}</span>
            </button>
          </div>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" disabled={busy} onClick={onCancel} className="btn-ghost">
            {pick('取消', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirmTakeover}
            className="btn-primary"
          >
            {pick('切换为 CodeDeck 接管', 'Switch to CodeDeck')}
          </button>
        </div>
      </div>
    </div>
  )
}
