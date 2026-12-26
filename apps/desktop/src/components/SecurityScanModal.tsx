import React, { useState } from 'react'
import { ShieldAlert, ShieldCheck, AlertTriangle, Lock, X } from 'lucide-react'
import type { PricingModel, SecurityScanReport } from '@codedeck/shared/types'
import { DEFAULT_UNLIMITED_MODELS, isUnlimitedTierModel } from '@codedeck/shared/types'

interface SecurityScanModalProps {
  open: boolean
  title: string
  report: SecurityScanReport | null
  targetAgents: string[]
  availableAgents: Array<{ id: string; name: string }>
  restrictedUnlimited?: boolean
  restrictionReason?: string
  has66codeLogin?: boolean
  pricingModels?: PricingModel[]
  onRequestLogin?: () => void
  onToggleAgent: (id: string) => void
  onCancel: () => void
  onConfirm: (allowOverride: boolean, selectedUnlimitedModel?: string) => void
}

export const SecurityScanModal: React.FC<SecurityScanModalProps> = ({
  open,
  title,
  report,
  targetAgents,
  availableAgents,
  restrictedUnlimited = false,
  restrictionReason,
  has66codeLogin = false,
  pricingModels = [],
  onRequestLogin,
  onToggleAgent,
  onCancel,
  onConfirm,
}) => {
  const unlimitedModelOptions = (() => {
    const live = pricingModels.filter((m) => isUnlimitedTierModel(m.model, m.tier)).map((m) => m.model)
    return Array.from(new Set([...live, ...DEFAULT_UNLIMITED_MODELS]))
  })()
  const blockedOtherModels = pricingModels
    .filter((m) => !isUnlimitedTierModel(m.model, m.tier))
    .map((m) => m.model)
    .slice(0, 12)

  const [selectedModel, setSelectedModel] = useState<string>(unlimitedModelOptions[0] || DEFAULT_UNLIMITED_MODELS[0])

  if (!open || !report) return null

  const isBlocked = report.verdict === 'blocked'
  const isCaution = report.verdict === 'caution'
  const lockBlocksInstall = restrictedUnlimited && !has66codeLogin

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2.5">
            {isBlocked ? (
              <ShieldAlert size={20} style={{ color: 'var(--danger-text)' }} />
            ) : isCaution ? (
              <AlertTriangle size={20} style={{ color: 'var(--warning-text)' }} />
            ) : (
              <ShieldCheck size={20} style={{ color: 'var(--success-text)' }} />
            )}
            <div>
              <h3 className="text-[15px] font-semibold text-fg">安装前静态安全体检</h3>
              <p className="text-[12px] text-fg-tertiary">{title}</p>
            </div>
          </div>
          <button onClick={onCancel} className="btn-ghost !h-7 !w-7 !p-0">
            <X size={15} />
          </button>
        </div>

        <div
          className="p-3.5 rounded-[10px] mb-4 flex items-center justify-between"
          style={{
            background: isBlocked
              ? 'var(--danger-soft)'
              : isCaution
                ? 'var(--warning-soft)'
                : 'var(--success-soft)',
            border: `1px solid ${isBlocked ? 'var(--danger-border)' : isCaution ? 'var(--warning-border)' : 'var(--success-border)'}`,
          }}
        >
          <div>
            <div className="text-[13px] font-semibold text-fg">
              {isBlocked
                ? '检测到高危风险（默认已拦截）'
                : isCaution
                  ? '检测到中低风险条目（请人工复核）'
                  : '静态安全审计通过（未发现窃密或高危命令）'}
            </div>
            <div className="text-[12px] text-fg-secondary mt-0.5">
              已扫描 {report.scannedFiles} 个文件 · 命中 {report.findings.length} 条规则
            </div>
          </div>
          <div className="num font-mono text-[22px] font-bold text-fg">{report.score}</div>
        </div>

        {report.findings.length > 0 && (
          <div className="mb-4 max-h-48 overflow-y-auto flex flex-col gap-2">
            {report.findings.map((f, idx) => (
              <div
                key={`${f.ruleId}-${idx}`}
                className="p-2.5 rounded-[8px] text-[12px]"
                style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-medium text-fg">{f.message}</span>
                  <span
                    className="badge-pill uppercase"
                    style={{
                      background: f.severity === 'high' ? 'var(--danger-soft)' : 'var(--warning-soft)',
                      color: f.severity === 'high' ? 'var(--danger-text)' : 'var(--warning-text)',
                    }}
                  >
                    {f.severity}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-fg-tertiary truncate">
                  {f.filePath}:{f.line} — {f.snippet}
                </div>
              </div>
            ))}
          </div>
        )}

        {restrictedUnlimited && (
          <div
            className="p-3.5 rounded-[10px] mb-4 flex flex-col gap-2.5"
            style={{
              background: 'var(--warning-soft)',
              border: '1px solid var(--warning-border)',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--warning-text)' }}>
                <Lock size={14} />
                <span>仅限 66code 无限组模型调用</span>
              </div>
              <span className="badge-pill font-mono" style={{ background: 'var(--bg-2)', color: 'var(--warning-text)' }}>
                模型已锁定
              </span>
            </div>
            <p className="text-[12px] text-fg-secondary">
              {restrictionReason || '检测到该技能/角色卡包含破除限制或无审查指令'}。为保障合规与稳定，仅允许选择 66code 无限组模型，其他模型已禁用无法选择。
            </p>
            <div>
              <label className="text-[11.5px] font-medium text-fg-secondary block mb-1">绑定调用模型（其他模型不可选）</label>
              <select
                data-testid="unlimited-model-select"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="input-field !h-9 font-mono text-[12px]"
              >
                <optgroup label="66code 无限组（可选）">
                  {unlimitedModelOptions.map((m) => (
                    <option key={m} value={m}>
                      {m} · 无限组
                    </option>
                  ))}
                </optgroup>
                {blockedOtherModels.length > 0 && (
                  <optgroup label="其他模型（不可选 · 仅限无限组）">
                    {blockedOtherModels.map((m) => (
                      <option key={m} value={m} disabled>
                        {m}（不可选）
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
            {!has66codeLogin && (
              <div className="flex items-center justify-between gap-2 pt-1 text-[12px]" style={{ color: 'var(--danger-text)' }}>
                <span>当前尚未登录 66code 账号，无法启用无限组调用。</span>
                {onRequestLogin && (
                  <button type="button" onClick={onRequestLogin} className="btn-primary !h-7 !px-2.5 text-[11.5px] shrink-0">
                    登录 66code
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div className="mb-5">
          <div className="text-[12px] font-medium text-fg-secondary mb-2">同步分发到本机 Agent</div>
          <div className="flex flex-wrap gap-1.5">
            {availableAgents.map((ag) => {
              const checked = targetAgents.includes(ag.id)
              return (
                <button
                  key={ag.id}
                  onClick={() => onToggleAgent(ag.id)}
                  className="px-2.5 py-1 rounded-[7px] text-[12px] cursor-pointer transition-colors"
                  style={{
                    background: checked ? 'var(--select-bg)' : 'var(--bg-2)',
                    color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${checked ? 'var(--accent-border)' : 'var(--border-default)'}`,
                  }}
                >
                  {checked ? '✓ ' : ''}
                  {ag.name}
                </button>
              )
            })}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button onClick={onCancel} className="btn-secondary">
            取消
          </button>
          {isBlocked ? (
            <button
              onClick={() => onConfirm(true, restrictedUnlimited ? selectedModel : undefined)}
              disabled={lockBlocksInstall}
              className="btn-secondary"
              style={{ color: 'var(--danger-text)', borderColor: 'var(--danger-border)' }}
            >
              我已核对源码，强行安装
            </button>
          ) : (
            <button
              onClick={() => onConfirm(false, restrictedUnlimited ? selectedModel : undefined)}
              disabled={lockBlocksInstall}
              className="btn-primary"
            >
              {lockBlocksInstall ? '请先登录 66code' : '确认安装并同步'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
