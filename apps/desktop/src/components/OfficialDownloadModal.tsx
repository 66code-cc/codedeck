import React, { useState } from 'react'
import { ShieldCheck, Download, ExternalLink, Copy, Check, X } from 'lucide-react'
import { ipc } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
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
  const { pick } = useI18n()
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
              <h3 className="text-[16px] font-semibold text-fg">
                {pick(`下载 ${agent.adapter.name}`, `Download ${agent.adapter.name}`)}
              </h3>
              <span
                className="badge-pill"
                style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
              >
                <ShieldCheck size={11} />
                {pick('官方正版', 'Official')}
              </span>
            </div>
            <p className="text-[12.5px] text-fg-secondary mt-1">
              {pick(
                `由 ${agent.adapter.vendor} 官方渠道直接提供，CodeDeck 不做任何二次打包。`,
                `Directly from ${agent.adapter.vendor}. Never repackaged by CodeDeck.`,
              )}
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
                  <div className="text-[13.5px] font-medium text-fg">
                    {pick('方式一 · 应用内直接下载安装', 'Option 1 · Direct In-App Install')}
                  </div>
                  <div className="text-[12px] text-fg-secondary mt-0.5">
                    {pick(
                      '自动从官方源获取最新版并完成安装，无需手动操作。',
                      'Automatically downloads and installs the latest official build.',
                    )}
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
                      ? pick(`正在官方直连下载 ${progressPct}%`, `Downloading ${progressPct}%`)
                      : pick('正在下载安装...', 'Installing...')
                    : pick(`立即官方下载 ${agent.adapter.name}`, `Download ${agent.adapter.name}`)}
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
              {canInApp
                ? pick('方式二 · 复制官方地址自行下载', 'Option 2 · Download Manually')
                : pick('前往官方网站下载', 'Download from Official Site')}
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
                <span>{copied ? pick('已复制', 'Copied') : pick('复制', 'Copy')}</span>
              </button>
            </div>
            <button
              onClick={async () => {
                await ipc.openExternal(officialUrl)
                onToast(
                  pick(`已在浏览器打开 ${agent.adapter.name} 官方下载页`, `Opened ${agent.adapter.name} download page`),
                  'info',
                )
              }}
              className={canInApp ? 'btn-secondary w-full' : 'btn-primary w-full'}
            >
              <ExternalLink size={14} />
              <span>{pick('浏览器打开官方下载页', 'Open Official Download Page')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
