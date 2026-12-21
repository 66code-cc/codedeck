import React, { useState } from 'react'
import { ShieldCheck, Download, ExternalLink, Copy, Check, X } from 'lucide-react'
import { ipc } from '@/lib/ipc'
import type { DetectedAgentStatus } from '@codedeck/shared/types'

interface OfficialDownloadModalProps {
  agent: DetectedAgentStatus | null
  progressPct?: number
  installing: boolean
  onClose: () => void
  onStartDirectInstall: (agent: DetectedAgentStatus, useChinaMirror: boolean) => Promise<void>
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function getOfficialDownloadUrl(agent: DetectedAgentStatus): string {
  const ins = agent.adapter.install
  return (
    ins.directDownloadWindows ||
    ins.windowsUrl ||
    ins.url ||
    agent.adapter.homepage
  )
}

export function supportsInAppInstall(agent: DetectedAgentStatus): boolean {
  const ins = agent.adapter.install
  return Boolean(
    ins.directDownloadWindows ||
      ins.directDownloadMacos ||
      ins.directDownloadLinux ||
      ins.windowsCommand ||
      ins.macosCommand ||
      ins.linuxCommand ||
      ins.command ||
      ins.repo,
  )
}

export const OfficialDownloadModal: React.FC<OfficialDownloadModalProps> = ({
  agent,
  progressPct,
  installing,
  onClose,
  onStartDirectInstall,
  onToast,
}) => {
  const [useMirror, setUseMirror] = useState(true)
  const [copied, setCopied] = useState(false)

  if (!agent) return null

  const officialUrl = getOfficialDownloadUrl(agent)
  const canInApp = supportsInAppInstall(agent)
  const hasMirror = Boolean(agent.adapter.install.mirrorCommand)

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(officialUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
      onToast('已复制官方下载地址', 'success')
    } catch {
      onToast('复制失败，请手动选中链接', 'error')
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel p-5 max-w-[460px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[16px] font-semibold text-fg">下载 {agent.adapter.name}</h3>
              <span
                className="badge-pill"
                style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
              >
                <ShieldCheck size={11} />
                官方正版
              </span>
            </div>
            <p className="text-[12.5px] text-fg-secondary mt-1">
              由 {agent.adapter.vendor} 官方渠道直接提供，CodeDeck 不做任何二次打包。
            </p>
          </div>
          <button onClick={onClose} className="btn-ghost !h-7 !w-7 !p-0">
            <X size={15} />
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          {/* Option 1: In-App Direct Official Download */}
          {canInApp && (
            <div
              className="p-4 rounded-[12px] flex flex-col gap-3"
              style={{ background: 'var(--bg-3)', border: '1px solid var(--border-default)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13.5px] font-medium text-fg">方式一 · 应用内直接下载安装</div>
                  <div className="text-[12px] text-fg-secondary mt-0.5">
                    自动从官方源获取最新版并完成安装，无需手动操作。
                  </div>
                </div>
              </div>

              {hasMirror && (
                <label className="flex items-center gap-2 text-[12px] text-fg-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useMirror}
                    onChange={(e) => setUseMirror(e.target.checked)}
                    className="accent-[var(--brand)]"
                  />
                  <span>国内 npm 镜像加速</span>
                </label>
              )}

              {installing && progressPct !== undefined && progressPct > 0 && (
                <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-5)' }}>
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${progressPct}%`, background: 'var(--brand)' }}
                  />
                </div>
              )}

              <button
                onClick={() => void onStartDirectInstall(agent, useMirror)}
                disabled={installing}
                className="btn-primary w-full"
              >
                <Download size={14} />
                <span>
                  {installing
                    ? progressPct !== undefined && progressPct > 0
                      ? `正在官方直连下载 ${progressPct}%`
                      : '正在下载安装...'
                    : `立即官方下载 ${agent.adapter.name}`}
                </span>
              </button>
            </div>
          )}

          {/* Option 2: Self-Download from Official URL */}
          <div
            className="p-4 rounded-[12px] flex flex-col gap-2.5"
            style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
          >
            <div className="text-[13.5px] font-medium text-fg">
              {canInApp ? '方式二 · 复制官方地址自行下载' : '前往官方网站下载'}
            </div>
            <div
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-[8px]"
              style={{ background: 'var(--bg-3)', border: '1px solid var(--border-subtle)' }}
            >
              <span className="font-mono text-[12px] text-fg-secondary truncate">{officialUrl}</span>
              <button
                onClick={() => void handleCopyUrl()}
                className="btn-ghost !h-7 !px-2 text-[12px] shrink-0"
              >
                {copied ? <Check size={13} style={{ color: 'var(--success-text)' }} /> : <Copy size={13} />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            </div>
            <button
              onClick={async () => {
                await ipc.openExternal(officialUrl)
                onToast(`已在浏览器打开 ${agent.adapter.name} 官方下载页`, 'info')
              }}
              className={canInApp ? 'btn-secondary w-full' : 'btn-primary w-full'}
            >
              <ExternalLink size={14} />
              <span>浏览器打开官方下载页</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
