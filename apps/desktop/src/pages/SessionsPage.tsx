import React, { useEffect, useState } from 'react'
import {
  Search,
  RefreshCw,
  Shield,
  ArrowRightLeft,
  Download,
  ChevronDown,
  ChevronRight,
  Lock,
  X,
  Play,
} from 'lucide-react'
import { ipc, type HandoffPackage } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import type { ArchivedMessage, ArchivedSessionSummary, DetectedAgentStatus } from '@codedeck/shared/types'

interface SessionsPageProps {
  agents: DetectedAgentStatus[]
  onLaunchHandoff: (handoff: { agentId: string; projectPath: string; prompt: string; initialCommand?: string }) => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const SessionsPage: React.FC<SessionsPageProps> = ({
  agents,
  onLaunchHandoff,
  onToast,
}) => {
  const { pick } = useI18n()
  const [query, setQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState('all')
  const [sessions, setSessions] = useState<ArchivedSessionSummary[]>([])
  const [selected, setSelected] = useState<ArchivedSessionSummary | null>(null)
  const [messages, setMessages] = useState<ArchivedMessage[]>([])
  const [expandedThink, setExpandedThink] = useState<Record<number, boolean>>({})
  const [scanning, setScanning] = useState(false)

  const [handoffPkg, setHandoffPkg] = useState<HandoffPackage | null>(null)
  const [handoffTargetAgent, setHandoffTargetAgent] = useState('codex')

  const loadSessions = async () => {
    const list = await ipc.searchArchivedSessions(query, agentFilter)
    setSessions(list)
    if (list.length > 0 && !selected) {
      setSelected(list[0])
    }
  }

  useEffect(() => {
    void loadSessions()
  }, [query, agentFilter])

  useEffect(() => {
    if (selected) {
      void ipc.getArchivedSessionMessages(selected.uuid).then(setMessages)
    } else {
      setMessages([])
    }
  }, [selected])

  const handleScanDisk = async () => {
    setScanning(true)
    try {
      const res = await ipc.scanLocalSessions()
      await loadSessions()
      onToast(
        `扫描 ${res.scannedFiles} 个本地日志，已永久归档 ${res.archivedSessions} 条会话`,
        'success',
      )
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setScanning(false)
    }
  }

  const handleExport = async (fmt: 'md' | 'html') => {
    if (!selected) return
    const text = await ipc.exportArchivedSession(selected.uuid, fmt)
    const blob = new Blob([text], { type: fmt === 'html' ? 'text/html' : 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${selected.agentId}-${selected.externalSessionId}.${fmt}`
    a.click()
    URL.revokeObjectURL(url)
    onToast(`已导出 ${fmt.toUpperCase()} 会话档案`, 'success')
  }

  // P1-7: Only allow handing off to INSTALLED CLI agents that support embedded PTY!
  const cliAgents = agents.filter((a) => a.installed && a.adapter.supportsEmbeddedPty)

  const handlePrepareHandoff = async () => {
    if (!selected) return
    const pkg = await ipc.buildHandoffPackage(selected.uuid)
    setHandoffPkg(pkg)
    const preferred =
      cliAgents.find((a) => a.adapter.id !== selected.agentId)?.adapter.id ||
      cliAgents[0]?.adapter.id ||
      ''
    setHandoffTargetAgent(preferred)
  }

  const handleResumeNative = async () => {
    if (!selected) return
    try {
      const res = await ipc.getSessionResume(selected.uuid)
      onLaunchHandoff({
        agentId: res.agentId,
        projectPath: res.projectPath,
        prompt: '',
        initialCommand: res.command,
      })
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left FTS5 Search & Session List */}
      <div
        className="w-[340px] shrink-0 h-full flex flex-col"
        style={{ background: 'var(--bg-1)', borderRight: '1px solid var(--border-subtle)' }}
      >
        <div className="p-3.5 flex flex-col gap-2.5" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
          <div className="flex items-center justify-between">
            <h1 className="text-[14px] font-semibold text-fg">{pick('历史对话记录', 'Session Archive')}</h1>
            <button onClick={handleScanDisk} disabled={scanning} className="btn-secondary !h-7 !px-2.5 text-[12px]">
              <RefreshCw size={12} className={scanning ? 'animate-spin' : ''} />
              <span>{scanning ? pick('同步中', 'Syncing') : pick('刷新记录', 'Rescan')}</span>
            </button>
          </div>

          <div className="relative">
            <Search size={13} className="absolute left-3 top-2.5 text-fg-tertiary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={pick('搜索历史对话内容...', 'Search conversations...')}
              className="input-field !h-8 !pl-8"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <select
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="input-field !h-7 text-[12px]"
            >
              <option value="all">{pick(`全部 Agent (${sessions.length})`, `All Agents (${sessions.length})`)}</option>
              <option value="claude-code">Claude Code</option>
              <option value="codex">Codex CLI</option>
              <option value="opencode">OpenCode</option>
              <option value="kimi-code">Kimi Code</option>
              <option value="zcode-cli">ZCode CLI</option>
            </select>
            <span
              className="badge-pill shrink-0"
              style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
              title={pick('所有对话正文 100% 留存本机 SQLite，绝不上传', 'All transcripts stay 100% local in SQLite')}
            >
              <Lock size={10} />
              {pick('仅本机', 'Local Only')}
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
          {sessions.map((s) => {
            const active = selected?.uuid === s.uuid
            return (
              <button
                key={s.uuid}
                onClick={() => setSelected(s)}
                className="w-full text-left p-3 rounded-[9px] cursor-pointer transition-colors"
                style={{
                  background: active ? 'var(--select-bg)' : 'transparent',
                  border: `1px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                }}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="badge-pill font-mono text-[10.5px] bg-surface-3 text-fg-secondary">
                    {s.agentId}
                  </span>
                  <span className="num font-mono text-[11px] text-fg-tertiary">
                    {s.messageCount} 条 · ¥{s.estimatedCostYuan.toFixed(2)}
                  </span>
                </div>
                <div className="text-[13px] font-medium text-fg line-clamp-1 mb-0.5">{s.title}</div>
                <div className="font-mono text-[11px] text-fg-tertiary truncate">{s.projectPath}</div>
              </button>
            )
          })}
          {sessions.length === 0 && (
            <div className="py-12 px-4 text-center text-[12.5px] text-fg-tertiary">
              {pick(
                '点击上方「刷新记录」自动归档 Claude Code / Codex / OpenCode / Kimi Code 历史会话，永久防 30 天清理。',
                'Click "Rescan" above to archive local Claude Code, Codex, OpenCode & Kimi Code sessions permanently.',
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right Conversation Reader + Cross-Agent Handoff */}
      <div className="flex-1 min-w-0 h-full flex flex-col bg-surface-0">
        {selected ? (
          <>
            <div
              className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0"
              style={{ background: 'var(--bg-1)', borderBottom: '1px solid var(--border-subtle)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold text-fg truncate">{selected.title}</h2>
                  {selected.permanentlyArchived && (
                    <span
                      className="badge-pill"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                    >
                      <Shield size={10} />
                      {pick('永久留档', 'Archived')}
                    </span>
                  )}
                </div>
                <div className="font-mono num text-[11.5px] text-fg-tertiary mt-0.5">
                  {selected.agentId} · {selected.projectPath} · In {selected.inputTokens.toLocaleString()} / Out{' '}
                  {selected.outputTokens.toLocaleString()} tokens
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => void handleExport('md')} className="btn-secondary !h-8 text-[12px]">
                  <Download size={13} />
                  <span>MD</span>
                </button>
                <button onClick={() => void handleExport('html')} className="btn-secondary !h-8 text-[12px]">
                  <Download size={13} />
                  <span>HTML</span>
                </button>
                <button onClick={handleResumeNative} className="btn-secondary !h-8 text-[12px]">
                  <Play size={13} />
                  <span>{pick('继续原会话', 'Resume')}</span>
                </button>
                <button onClick={handlePrepareHandoff} className="btn-primary !h-8 text-[12px]">
                  <ArrowRightLeft size={13} />
                  <span>{pick('跨 Agent 接力', 'Handoff')}</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-3.5 max-w-[920px]">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className="p-4 rounded-[10px]"
                  style={{
                    background: m.role === 'user' ? 'var(--bg-2)' : 'var(--bg-1)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span
                      className="text-[11px] font-mono uppercase font-semibold"
                      style={{ color: m.role === 'user' ? 'var(--accent-text)' : 'var(--success-text)' }}
                    >
                      {m.role}
                    </span>
                    {m.toolName && (
                      <span className="badge-pill font-mono bg-surface-3 text-fg-tertiary">
                        tool: {m.toolName}
                      </span>
                    )}
                  </div>

                  {m.thinking && (
                    <div className="mb-2.5">
                      <button
                        onClick={() =>
                          setExpandedThink((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                        }
                        className="flex items-center gap-1 text-[11.5px] text-fg-tertiary hover:text-fg cursor-pointer mb-1"
                      >
                        {expandedThink[m.id] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>思维链（Thinking）</span>
                      </button>
                      {expandedThink[m.id] && (
                        <pre
                          className="p-2.5 rounded-[7px] font-mono text-[11.5px] text-fg-tertiary whitespace-pre-wrap m-0"
                          style={{ background: 'var(--bg-3)' }}
                        >
                          {m.thinking}
                        </pre>
                      )}
                    </div>
                  )}

                  <div className="text-[13px] text-fg whitespace-pre-wrap leading-[21px]">
                    {m.content}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-[13px] text-fg-tertiary">
            {pick(
              '在左侧选择一条历史会话查看详情或发起跨 Agent 接力',
              'Select a conversation on the left to inspect or hand off to another agent',
            )}
          </div>
        )}
      </div>

      {/* Cross-Agent Handoff Modal */}
      {handoffPkg && (
        <div className="modal-backdrop" onClick={() => setHandoffPkg(null)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-[15px] font-semibold text-fg">跨 Agent 无缝接力（Handoff）</h3>
                <p className="text-[12px] text-fg-tertiary">
                  自动提取当前会话进展与 Git 变更摘要，一键拉起另一个 Agent 接续干活。
                </p>
              </div>
              <button onClick={() => setHandoffPkg(null)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>

            <div className="mb-3">
              <label className="block text-[12px] text-fg-secondary mb-1.5">交给哪位已安装的终端 Agent 继续？</label>
              {cliAgents.length > 0 ? (
                <select
                  value={handoffTargetAgent}
                  onChange={(e) => setHandoffTargetAgent(e.target.value)}
                  className="input-field"
                >
                  {cliAgents.map((a) => (
                    <option key={a.adapter.id} value={a.adapter.id}>
                      {a.adapter.name} ({a.adapter.vendor}) · 已安装
                    </option>
                  ))}
                </select>
              ) : (
                <div
                  className="p-2.5 rounded-[8px] text-[12px]"
                  style={{ background: 'var(--warning-soft)', color: 'var(--warning-text)' }}
                >
                  本机暂未检测到已安装的终端 CLI Agent（如 Claude Code / Codex CLI），可先复制下方摘要手动粘贴。
                </div>
              )}
            </div>

            <textarea
              value={handoffPkg.handoffPrompt}
              onChange={(e) => setHandoffPkg({ ...handoffPkg, handoffPrompt: e.target.value })}
              rows={9}
              className="w-full p-3 rounded-[8px] font-mono text-[12px] outline-none mb-4"
              style={{ background: 'var(--bg-3)', border: '1px solid var(--border-default)' }}
            />

            <div className="flex justify-end gap-2">
              <button onClick={() => setHandoffPkg(null)} className="btn-secondary">
                取消
              </button>
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(handoffPkg.handoffPrompt)
                    onToast('交接摘要已复制到剪贴板', 'success')
                  } catch {
                    onToast('复制失败，请手动全选文本框内容复制', 'error')
                  }
                }}
                className="btn-secondary"
              >
                仅复制摘要
              </button>
              <button
                disabled={!handoffTargetAgent || cliAgents.length === 0}
                onClick={() => {
                  if (!handoffTargetAgent) return
                  onLaunchHandoff({
                    agentId: handoffTargetAgent,
                    projectPath: handoffPkg.projectPath,
                    prompt: handoffPkg.handoffPrompt,
                  })
                  setHandoffPkg(null)
                }}
                className="btn-primary"
              >
                <ArrowRightLeft size={14} />
                <span>{handoffTargetAgent ? `在工作台拉起 ${handoffTargetAgent}` : '暂无可用目标'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
