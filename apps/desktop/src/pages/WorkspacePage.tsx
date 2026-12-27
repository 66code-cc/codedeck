import React, { useEffect, useRef, useState } from 'react'
import {
  FolderPlus,
  GitBranch,
  Play,
  Plus,
  X,
  FileDiff,
  ExternalLink,
  RefreshCw,
  Trash2,
  Terminal,
  Copy,
  Bell,
  Columns2,
  Send,
  GitCommitHorizontal,
  Lock,
} from 'lucide-react'
import { ipc, type AuthState } from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import { TerminalPane } from '@/components/TerminalPane'
import {
  DEFAULT_UNLIMITED_MODELS,
  isUnlimitedTierModel,
  UNLIMITED_TIER_ID,
} from '@codedeck/shared/types'
import type {
  DetectedAgentStatus,
  GitDiffFile,
  InstalledAsset,
  PricingModel,
  ProviderConfig,
  PtySessionInfo,
  WorkspaceProject,
  WorktreeInfo,
} from '@codedeck/shared/types'

interface WorkspacePageProps {
  auth?: AuthState | null
  agents: DetectedAgentStatus[]
  providers: ProviderConfig[]
  pendingHandoff: { agentId: string; projectPath: string; prompt: string; initialCommand?: string } | null
  onConsumeHandoff: () => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const WorkspacePage: React.FC<WorkspacePageProps> = ({
  auth: _auth,
  agents,
  providers,
  pendingHandoff,
  onConsumeHandoff,
  onToast,
}) => {
  const { pick } = useI18n()
  const [projects, setProjects] = useState<WorkspaceProject[]>([])
  const [selectedProject, setSelectedProject] = useState<WorkspaceProject | null>(null)
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([])
  const [selectedWorktree, setSelectedWorktree] = useState<WorktreeInfo | null>(null)
  const [sessions, setSessions] = useState<PtySessionInfo[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [secondarySessionId, setSecondarySessionId] = useState<string | null>(null)
  const [splitMode, setSplitMode] = useState(false)
  const [diffOpen, setDiffOpen] = useState(true)
  // P0-1: Atomic request-ordered diff state (eliminates stale A-response overwriting B!)
  const diffReqIdRef = useRef(0)
  const [diffTargetPath, setDiffTargetPath] = useState<string>('')
  const [diffTargetBranch, setDiffTargetBranch] = useState<string>('')
  const [diffReady, setDiffReady] = useState<boolean>(false)
  const [diffFiles, setDiffFiles] = useState<GitDiffFile[]>([])
  const [selectedDiffFile, setSelectedDiffFile] = useState<GitDiffFile | null>(null)
  const [reviewComment, setReviewComment] = useState('')
  const [commitMsg, setCommitMsg] = useState('')
  const [committing, setCommitting] = useState(false)
  const [handoffBanner, setHandoffBanner] = useState<{
    sessionId: string
    agentId: string
    prompt: string
    copiedToClipboard: boolean
    sentToTerminal?: boolean
  } | null>(null)

  // New session / worktree modal state
  const [newModalOpen, setNewModalOpen] = useState(false)
  const [newBranch, setNewBranch] = useState('')
  const [createNewWt, setCreateNewWt] = useState(false)
  const [launchAgentId, setLaunchAgentId] = useState('claude-code')
  const [launchProviderId, setLaunchProviderId] = useState('66code-official')
  const [launchModel, setLaunchModel] = useState('claude-sonnet-5-5')
  const [useProxy, setUseProxy] = useState(true)
  const [routingOn, setRoutingOn] = useState(true)
  const [launching, setLaunching] = useState(false)
  const [installedAssets, setInstalledAssets] = useState<InstalledAsset[]>([])
  const [pricingModels, setPricingModels] = useState<PricingModel[]>([])

  const cliAgents = agents.filter((a) => a.adapter.supportsEmbeddedPty)

  const unlimitedModelOptions = (() => {
    const live = pricingModels.filter((m) => isUnlimitedTierModel(m.model, m.tier)).map((m) => m.model)
    return Array.from(new Set([...live, ...DEFAULT_UNLIMITED_MODELS]))
  })()
  const nonUnlimitedModels = pricingModels
    .filter((m) => !isUnlimitedTierModel(m.model, m.tier))
    .map((m) => m.model)
    .slice(0, 12)
  const launchAgentRestricted = installedAssets.some(
    (a) => a.enabled && a.restrictedTier === UNLIMITED_TIER_ID && a.syncedAgents.includes(launchAgentId),
  )

  const loadProjects = async () => {
    const list = await ipc.listWorkspaces()
    setProjects(list)
    if (list.length > 0 && !selectedProject) {
      setSelectedProject(list[0])
    }
  }

  const loadDiffForWorktree = async (wtPath: string, wtBranch: string) => {
    const reqId = ++diffReqIdRef.current
    setDiffTargetPath(wtPath)
    setDiffTargetBranch(wtBranch)
    setDiffReady(false)
    setDiffFiles([])
    setSelectedDiffFile(null)
    if (!wtPath) return
    try {
      const diffs = await ipc.getWorktreeDiff(wtPath)
      // Drop out-of-order stale response if user switched worktree while awaiting!
      if (reqId !== diffReqIdRef.current) return
      setDiffFiles(diffs)
      setSelectedDiffFile(diffs[0] || null)
      setDiffReady(true)
    } catch {
      if (reqId !== diffReqIdRef.current) return
      setDiffFiles([])
      setSelectedDiffFile(null)
      setDiffReady(true)
    }
  }

  const loadWorktreesAndDiff = async (proj: WorkspaceProject) => {
    try {
      const wts = await ipc.listWorktrees(proj.rootPath)
      setWorktrees(wts)
      const active = wts[0] || null
      setSelectedWorktree(active)
      if (active) {
        await loadDiffForWorktree(active.path, active.branch)
      } else {
        ++diffReqIdRef.current
        setDiffTargetPath('')
        setDiffTargetBranch('')
        setDiffReady(false)
        setDiffFiles([])
        setSelectedDiffFile(null)
      }
    } catch {
      const fallback: WorktreeInfo = {
        path: proj.rootPath,
        branch: proj.defaultBranch || 'main',
        head: 'working',
        isMain: true,
        dirtyCount: 0,
      }
      setWorktrees([fallback])
      setSelectedWorktree(fallback)
      ++diffReqIdRef.current
      setDiffTargetPath(fallback.path)
      setDiffTargetBranch(fallback.branch)
      setDiffReady(true)
      setDiffFiles([])
      setSelectedDiffFile(null)
    }
  }

  useEffect(() => {
    void loadProjects()
    void ipc.listInstalledAssets().then(setInstalledAssets).catch(() => {})
    void ipc.get66codePricing().then(setPricingModels).catch(() => {})
    void ipc.listPtySessions().then((list) => {
      if (list.length > 0) {
        setSessions(list)
        setActiveSessionId(list[0].id)
      }
    })
  }, [])

  useEffect(() => {
    if (launchAgentRestricted) {
      setLaunchProviderId('66code-official')
      setUseProxy(true)
      if (!isUnlimitedTierModel(launchModel)) {
        setLaunchModel(unlimitedModelOptions[0] || DEFAULT_UNLIMITED_MODELS[0])
      }
    }
  }, [launchAgentRestricted, launchAgentId])

  useEffect(() => {
    if (selectedProject) {
      void loadWorktreesAndDiff(selectedProject)
    }
  }, [selectedProject])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<{ sessionId: string; status: PtySessionInfo['status'] }>('pty:status', (ev) => {
        setSessions((prev) =>
          prev.map((s) => (s.id === ev.sessionId ? { ...s, status: ev.status } : s)),
        )
        if (ev.status === 'needs-approval') {
          onToast('有终端 Agent 正在等待你的交互确认', 'info')
        }
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      if (unlisten) unlisten()
    }
  }, [onToast])

  // Auto-open terminal session when coming from Cross-Agent Handoff
  useEffect(() => {
    if (!pendingHandoff) return
    const run = async () => {
      try {
        const info = await ipc.spawnPtySession({
          title: pendingHandoff.initialCommand
            ? `续聊 · ${pendingHandoff.agentId}`
            : `接力 · ${pendingHandoff.agentId}`,
          agentId: pendingHandoff.agentId,
          projectPath: pendingHandoff.projectPath,
          worktreePath: pendingHandoff.projectPath,
          branch: pendingHandoff.initialCommand ? 'resume' : 'handoff',
          providerId: providers[0]?.id || '66code-official',
          model: undefined,
          useLocalProxy: true,
          routingEnabled: true,
          initialCommand: pendingHandoff.initialCommand,
          cols: 110,
          rows: 30,
        })
        setSessions((prev) => [info, ...prev])
        setActiveSessionId(info.id)
        if (!pendingHandoff.initialCommand && pendingHandoff.prompt) {
          let copied = false
          try {
            await navigator.clipboard.writeText(pendingHandoff.prompt)
            copied = true
          } catch {
            copied = false
          }
          setHandoffBanner({
            sessionId: info.id,
            agentId: pendingHandoff.agentId,
            prompt: pendingHandoff.prompt,
            copiedToClipboard: copied,
          })
          onToast(
            copied
              ? `已启动 ${pendingHandoff.agentId}，交接摘要已复制到剪贴板（待粘贴或点击上方一键送入）`
              : `已启动 ${pendingHandoff.agentId}，请点击上方按钮将交接摘要直接送入终端`,
            copied ? 'info' : 'error',
          )
        } else {
          onToast(`已在 ${pendingHandoff.agentId} 恢复原会话`, 'success')
        }
      } catch (err) {
        onToast(String(err), 'error')
      } finally {
        onConsumeHandoff()
      }
    }
    void run()
  }, [pendingHandoff, providers, onConsumeHandoff, onToast])

  const handleAddProject = async () => {
    const folder = await ipc.pickFolder()
    if (!folder) return
    const name = folder.split(/[\\/]/).filter(Boolean).pop() || 'Project'
    const ws = await ipc.addWorkspace(name, folder)
    setProjects((prev) => [ws, ...prev.filter((p) => p.id !== ws.id)])
    setSelectedProject(ws)
    onToast(`已添加工作区 ${name}`, 'success')
  }

  const handleRefreshDiff = async (explicitPath?: string, explicitBranch?: string) => {
    const target = explicitPath || diffTargetPath || selectedWorktree?.path
    const branch = explicitBranch || diffTargetBranch || selectedWorktree?.branch || ''
    if (!target) return
    await loadDiffForWorktree(target, branch)
  }

  const handleLaunchSession = async () => {
    setLaunching(true)
    try {
      const rootPath = selectedProject?.rootPath || ''
      let targetWt = selectedWorktree?.path || rootPath
      let branch = selectedWorktree?.branch || selectedProject?.defaultBranch || 'local'

      if (selectedProject && createNewWt && newBranch.trim()) {
        const wt = await ipc.createWorktree(selectedProject.rootPath, newBranch.trim())
        targetWt = wt.path
        branch = wt.branch
        setWorktrees((prev) => [...prev, wt])
        setSelectedWorktree(wt)
      }

      // Honor active AgentProfile isolatedHomeDir if configured in AgentsPage
      const profiles = await ipc.listAgentProfiles(launchAgentId)
      const activeProf = profiles.find((p) => p.active)

      const info = await ipc.spawnPtySession({
        title: `${launchAgentId} · ${branch}`,
        agentId: launchAgentId,
        projectPath: rootPath,
        worktreePath: targetWt,
        branch,
        providerId: launchProviderId,
        model: launchModel.trim() || undefined,
        useLocalProxy: useProxy,
        routingEnabled: routingOn,
        isolatedHome: activeProf?.isolatedHomeDir || undefined,
        cols: 112,
        rows: 32,
      })

      setSessions((prev) => {
        const next = [info, ...prev]
        if (next.length >= 2 && !secondarySessionId) {
          setSecondarySessionId(next[1].id)
        }
        return next
      })
      setActiveSessionId(info.id)
      setNewModalOpen(false)
      setNewBranch('')
      setCreateNewWt(false)
      onToast(`已启动 ${launchAgentId}（${useProxy ? '进程级 127.0.0.1 智能代理' : 'Direct 直连'}）`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setLaunching(false)
    }
  }

  const handleCloseSession = async (id: string) => {
    await ipc.closePtySession(id)
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id)
      if (activeSessionId === id) {
        setActiveSessionId(next[0]?.id || null)
      }
      return next
    })
  }

  const activeSession = sessions.find((s) => s.id === activeSessionId) || null

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left Project & Worktree Tree */}
      <div
        className="w-[248px] shrink-0 h-full flex flex-col"
        style={{ background: 'var(--bg-1)', borderRight: '1px solid var(--border-subtle)' }}
      >
        <div
          className="px-3.5 h-12 flex items-center justify-between"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <span className="text-[13px] font-semibold text-fg">
            {pick('项目与 Worktree', 'Projects & Worktrees')}
          </span>
          <button
            onClick={handleAddProject}
            className="btn-ghost !h-7 !px-2 text-[12px]"
            title={pick('添加项目', 'Add project')}
          >
            <FolderPlus size={14} />
            <span>{pick('添加', 'Add')}</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 flex flex-col gap-3">
          {projects.map((proj) => {
            const isSel = selectedProject?.id === proj.id
            return (
              <div key={proj.id} className="flex flex-col gap-1">
                <div
                  onClick={() => setSelectedProject(proj)}
                  className="flex items-center justify-between px-2.5 py-2 rounded-[8px] cursor-pointer transition-colors"
                  style={{
                    background: isSel ? 'var(--bg-3)' : 'transparent',
                    color: isSel ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <div className="truncate">
                    <div className="text-[13px] font-medium truncate">{proj.name}</div>
                    <div className="font-mono text-[11px] text-fg-tertiary truncate">{proj.rootPath}</div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      void ipc.removeWorkspace(proj.id).then(loadProjects)
                    }}
                    className="btn-ghost !h-6 !w-6 !p-0 opacity-60 hover:opacity-100"
                    title="移除"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>

                {isSel && (
                  <div className="pl-2.5 flex flex-col gap-1">
                    {worktrees.map((wt) => {
                      const wtSel = selectedWorktree?.path === wt.path
                      return (
                        <button
                          key={wt.path}
                          onClick={() => {
                            setSelectedWorktree(wt)
                            void loadDiffForWorktree(wt.path, wt.branch)
                          }}
                          className="w-full flex items-center justify-between px-2.5 h-8 rounded-[7px] text-[12px] cursor-pointer text-left transition-colors"
                          style={{
                            background: wtSel ? 'var(--select-bg)' : 'transparent',
                            color: wtSel ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <GitBranch size={12} />
                            <span className="font-mono truncate">{wt.branch}</span>
                          </span>
                          {wt.dirtyCount > 0 && (
                            <span
                              className="num font-mono text-[11px] px-1.5 rounded-full"
                              style={{ background: 'var(--warning-soft)', color: 'var(--warning-text)' }}
                            >
                              {wt.dirtyCount}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}

          {projects.length === 0 && (
            <div className="p-4 text-center text-[12px] text-fg-tertiary">
              {pick(
                '点击右上角添加本地 Git 仓库，即可创建隔离 Worktree 并行启动多个 Agent。',
                'Add a local Git repository above to run isolated Worktree agents in parallel.',
              )}
            </div>
          )}
        </div>

        <div className="p-2.5" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          <button onClick={() => setNewModalOpen(true)} className="btn-primary w-full">
            <Plus size={14} />
            <span>{pick('新建 Agent 终端', 'New Agent Terminal')}</span>
          </button>
        </div>
      </div>

      {/* Center Multi-Terminal PTY Area */}
      <div className="flex-1 min-w-0 h-full flex flex-col bg-surface-0">
        {/* Session Tabs + Action Toolbar */}
        <div
          className="h-12 px-3 flex items-center justify-between gap-2 shrink-0"
          style={{ background: 'var(--bg-1)', borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center gap-1.5 overflow-x-auto flex-1">
            {sessions.map((s) => {
              const active = s.id === activeSessionId
              return (
                <div
                  key={s.id}
                  onClick={() => setActiveSessionId(s.id)}
                  className="flex items-center gap-2 h-8 px-2.5 rounded-[7px] text-[12px] cursor-pointer shrink-0 transition-colors"
                  style={{
                    background: active ? 'var(--bg-3)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    border: active ? '1px solid var(--border-default)' : '1px solid transparent',
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{
                      background:
                        s.status === 'needs-approval'
                          ? 'var(--probe-warn)'
                          : s.status === 'exited'
                            ? 'var(--text-tertiary)'
                            : 'var(--probe-ok)',
                    }}
                  />
                  <span className="font-medium truncate max-w-[140px]">{s.title}</span>
                  {s.status === 'needs-approval' && <Bell size={11} style={{ color: 'var(--warning-text)' }} />}
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleCloseSession(s.id)
                    }}
                    className="hover:text-fg opacity-60 hover:opacity-100 cursor-pointer"
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
            <button onClick={() => setNewModalOpen(true)} className="btn-ghost !h-8 !px-2 text-[12px]">
              <Plus size={14} />
              <span>{pick('启动', 'Launch')}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {selectedWorktree && (
              <>
                <button
                  onClick={() => void ipc.openExternalTool('vscode', activeSession?.worktreePath || selectedWorktree.path)}
                  className="btn-ghost !h-8 text-[12px]"
                  title={pick('在 VS Code 中打开当前 Worktree', 'Open in VS Code')}
                >
                  <ExternalLink size={13} />
                  <span>VS Code</span>
                </button>
                <button
                  onClick={() => void ipc.openExternalTool('terminal', activeSession?.worktreePath || selectedWorktree.path)}
                  className="btn-ghost !h-8 text-[12px]"
                  title={pick('在外部系统终端打开', 'Open in external terminal')}
                >
                  <Terminal size={13} />
                  <span>{pick('外部终端', 'Terminal')}</span>
                </button>
              </>
            )}
            {sessions.length >= 2 && (
              <button
                onClick={() => {
                  const nextSplit = !splitMode
                  setSplitMode(nextSplit)
                  if (nextSplit && !secondarySessionId) {
                    const other = sessions.find((s) => s.id !== activeSessionId)
                    if (other) setSecondarySessionId(other.id)
                  }
                }}
                className="btn-secondary !h-8 text-[12px]"
                style={splitMode ? { borderColor: 'var(--accent-border)', color: 'var(--accent-text)' } : undefined}
                title={pick('左右双终端分屏并行观察', 'Toggle split terminal view')}
              >
                <Columns2 size={13} />
                <span>{splitMode ? pick('取消分屏', 'Unsplit') : pick('双栏分屏', 'Split View')}</span>
              </button>
            )}
            <button
              onClick={() => setDiffOpen((v) => !v)}
              className="btn-secondary !h-8 text-[12px]"
              style={diffOpen ? { borderColor: 'var(--accent-border)', color: 'var(--accent-text)' } : undefined}
            >
              <FileDiff size={13} />
              <span className="num">Diff ({diffFiles.length})</span>
            </button>
          </div>
        </div>

        {/* Embedded PTY Terminal Viewport (Single or Split 2-Pane) */}
        <div
          className={splitMode && sessions.length >= 2 ? 'flex-1 min-h-0 grid grid-cols-2 divide-x' : 'flex-1 min-h-0 relative'}
          style={{ background: 'var(--code-bg)', borderColor: 'var(--border-subtle)' }}
        >
          {sessions.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center">
              <div
                className="w-12 h-12 rounded-[12px] flex items-center justify-center mb-4"
                style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
              >
                <Terminal size={22} style={{ color: 'var(--brand)' }} />
              </div>
              <h2 className="text-[16px] font-semibold text-fg mb-1.5">终端工作台</h2>
              <p className="text-[13px] text-fg-secondary max-w-sm mb-5">
                在独立终端里并行运行多个 AI 编程工具，支持分支隔离与实时代码差异查看。
              </p>
              <div className="flex items-center gap-2.5">
                <button onClick={() => setNewModalOpen(true)} className="btn-primary">
                  <Play size={14} />
                  <span>启动 AI 终端</span>
                </button>
                <button onClick={handleAddProject} className="btn-secondary">
                  <FolderPlus size={14} />
                  <span>选择本地项目</span>
                </button>
              </div>
            </div>
          ) : splitMode && sessions.length >= 2 ? (
            <>
              <div className="relative h-full min-w-0">
                {sessions.map((s) => (
                  <TerminalPane
                    key={`left-${s.id}`}
                    sessionId={s.id}
                    agentId={s.agentId}
                    worktreePath={s.worktreePath}
                    branch={s.branch}
                    model={s.model}
                    active={s.id === activeSessionId}
                  />
                ))}
              </div>
              <div className="relative h-full min-w-0">
                {sessions.map((s) => (
                  <TerminalPane
                    key={`right-${s.id}`}
                    sessionId={s.id}
                    agentId={s.agentId}
                    worktreePath={s.worktreePath}
                    branch={s.branch}
                    model={s.model}
                    active={s.id === (secondarySessionId || sessions.find((x) => x.id !== activeSessionId)?.id)}
                  />
                ))}
              </div>
            </>
          ) : (
            sessions.map((s) => (
              <TerminalPane
                key={s.id}
                sessionId={s.id}
                agentId={s.agentId}
                worktreePath={s.worktreePath}
                branch={s.branch}
                model={s.model}
                active={s.id === activeSessionId}
              />
            ))
          )}
        </div>
      </div>

      {/* Right Collapsible Git Diff Review Drawer */}
      {diffOpen && (
        <div
          className="w-[340px] shrink-0 h-full flex flex-col"
          style={{ background: 'var(--bg-1)', borderLeft: '1px solid var(--border-subtle)' }}
        >
          <div
            className="px-3.5 py-2 flex items-center justify-between gap-2"
            style={{ borderBottom: '1px solid var(--border-subtle)' }}
          >
            <div className="min-w-0">
              <span className="text-[13px] font-semibold text-fg flex items-center gap-1.5">
                <FileDiff size={14} />
                变更审查
              </span>
              {diffTargetPath && (
                <div className="font-mono text-[10.5px] text-fg-tertiary truncate mt-0.5" title={diffTargetPath}>
                  目标：{diffTargetBranch || 'worktree'} · {diffTargetPath.split(/[\\/]/).filter(Boolean).pop()}
                </div>
              )}
            </div>
            <button onClick={() => void handleRefreshDiff()} className="btn-ghost !h-7 !px-2 text-[12px] shrink-0">
              <RefreshCw size={12} />
              <span>刷新</span>
            </button>
          </div>
          {handoffBanner && (
            <div
              className="px-3 py-2 text-[11.5px] flex flex-col gap-1.5"
              style={{
                background: 'var(--accent-soft)',
                borderBottom: '1px solid var(--accent-border)',
                color: 'var(--accent-text)',
              }}
            >
              <div>
                {handoffBanner.sentToTerminal
                  ? `已向 ${handoffBanner.agentId} 终端发送交接摘要`
                  : handoffBanner.copiedToClipboard
                    ? `交接摘要已复制到剪贴板（请确认 ${handoffBanner.agentId} 已就绪后按 Ctrl+V 粘贴，或点下方送入）`
                    : `剪贴板未写入，请确认 ${handoffBanner.agentId} 已就绪后点击下方送入`}
              </div>
              <div className="flex items-center gap-2">
                {!handoffBanner.sentToTerminal && (
                  <button
                    onClick={async () => {
                      try {
                        await ipc.writePtyInput(handoffBanner.sessionId, `${handoffBanner.prompt}\r`)
                        setHandoffBanner((prev) => (prev ? { ...prev, sentToTerminal: true } : null))
                        onToast('已向目标终端发送交接摘要', 'success')
                      } catch (err) {
                        onToast(String(err), 'error')
                      }
                    }}
                    className="btn-primary !h-6 !px-2 text-[11px]"
                  >
                    确认就绪后送入终端
                  </button>
                )}
                <button
                  onClick={() => setHandoffBanner(null)}
                  className="btn-ghost !h-6 !px-2 text-[11px]"
                >
                  关闭
                </button>
              </div>
            </div>
          )}

          <div className="p-2.5 flex flex-col gap-1 max-h-[210px] overflow-y-auto" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
            {diffFiles.map((f) => {
              const sel = selectedDiffFile?.path === f.path
              return (
                <button
                  key={f.path}
                  onClick={() => setSelectedDiffFile(f)}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-[7px] text-[12px] cursor-pointer text-left"
                  style={{
                    background: sel ? 'var(--select-bg)' : 'transparent',
                    color: sel ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  <span className="font-mono truncate mr-2">
                    <span className="mr-1.5 font-semibold">{f.status}</span>
                    {f.path}
                  </span>
                  <span className="num font-mono text-[11px] shrink-0">
                    <span style={{ color: 'var(--success-text)' }}>+{f.additions}</span>{' '}
                    <span style={{ color: 'var(--danger-text)' }}>-{f.deletions}</span>
                  </span>
                </button>
              )
            })}
            {diffFiles.length === 0 && (
              <div className="py-6 text-center text-[12px] text-fg-tertiary">当前工作区干净，无未提交改动</div>
            )}
          </div>

          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {selectedDiffFile ? (
              (() => {
                // P0-1: Only target a terminal session belonging to the SAME worktree being reviewed!
                const normPath = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
                const diffNorm = normPath(diffTargetPath)
                const matchingSession =
                  (activeSession && normPath(activeSession.worktreePath) === diffNorm
                    ? activeSession
                    : sessions.find((s) => normPath(s.worktreePath) === diffNorm)) || null

                const sendToMatchingSession = (text: string, okMsg: string) => {
                  if (!matchingSession) {
                    onToast(
                      `当前没有属于工作树「${diffTargetBranch || diffTargetPath}」的终端，请先为该工作树启动终端后再发送`,
                      'error',
                    )
                    return false
                  }
                  void ipc.writePtyInput(matchingSession.id, text)
                  onToast(okMsg, 'success')
                  return true
                }

                return (
              <>
                <div className="px-3 py-2 flex items-center justify-between bg-surface-2">
                  <span className="font-mono text-[11px] text-fg-secondary truncate">
                    {selectedDiffFile.path}
                  </span>
                  <button
                    onClick={() => {
                      sendToMatchingSession(
                        `请审查文件 ${selectedDiffFile.path} 的最新变更。\r`,
                        `已将文件路径发送到「${diffTargetBranch || '当前工作树'}」对应终端`,
                      )
                    }}
                    className="btn-ghost !h-6 !px-2 text-[11px]"
                    title={
                      matchingSession
                        ? `发送到 ${matchingSession.title}`
                        : `该工作树尚未启动对应终端`
                    }
                  >
                    <Copy size={11} />
                    <span>送入终端</span>
                  </button>
                </div>
                <pre
                  className="flex-1 overflow-auto p-3 m-0 font-mono text-[11.5px] leading-[18px]"
                  style={{ background: 'var(--code-bg)', color: 'var(--code-text)' }}
                >
                  {selectedDiffFile.patch.split('\n').map((line, i) => {
                    const color = line.startsWith('+')
                      ? 'var(--success-text)'
                      : line.startsWith('-')
                        ? 'var(--danger-text)'
                        : line.startsWith('@@')
                          ? 'var(--accent-text)'
                          : 'var(--code-text)'
                    return (
                      <div key={i} style={{ color }}>
                        {line || ' '}
                      </div>
                    )
                  })}
                </pre>
                {/* Orca-style Review Comment -> Send ONLY into matching worktree terminal */}
                <div className="p-2.5 flex flex-col gap-2" style={{ background: 'var(--bg-2)', borderTop: '1px solid var(--border-subtle)' }}>
                  <div className="flex gap-1.5">
                    <input
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && reviewComment.trim()) {
                          if (
                            sendToMatchingSession(
                              `关于文件 ${selectedDiffFile.path} 的审查意见：${reviewComment.trim()}\r`,
                              `已将 Diff 审查批注回传至「${diffTargetBranch || '对应'}」终端`,
                            )
                          ) {
                            setReviewComment('')
                          }
                        }
                      }}
                      placeholder={
                        matchingSession
                          ? `写批注，回车发往 ${matchingSession.title}...`
                          : '请先为此工作树启动终端以回传批注...'
                      }
                      className="input-field !h-7 text-[11.5px] flex-1"
                    />
                    <button
                      disabled={!matchingSession || !reviewComment.trim()}
                      onClick={() => {
                        if (!reviewComment.trim()) return
                        if (
                          sendToMatchingSession(
                            `关于文件 ${selectedDiffFile.path} 的审查意见：${reviewComment.trim()}\r`,
                            `已将 Diff 审查批注回传至「${diffTargetBranch || '对应'}」终端`,
                          )
                        ) {
                          setReviewComment('')
                        }
                      }}
                      className="btn-primary !h-7 !px-2 text-[11.5px]"
                      title={
                        matchingSession
                          ? `回传批注至 ${matchingSession.title}`
                          : '当前工作树无匹配终端'
                      }
                    >
                      <Send size={11} />
                    </button>
                  </div>
                  {/* Quick Stage & Commit */}
                  {diffFiles.length > 0 && (
                    <div className="flex gap-1.5">
                      <input
                        value={commitMsg}
                        onChange={(e) => setCommitMsg(e.target.value)}
                        placeholder="输入 commit message 一键提交..."
                        className="input-field !h-7 text-[11.5px] flex-1"
                      />
                      <button
                        disabled={committing || !commitMsg.trim() || !diffTargetPath || !diffReady}
                        onClick={async () => {
                          // P0-1: Commit ONLY when diff is fully loaded and bound to diffTargetPath!
                          const target = diffTargetPath
                          const branch = diffTargetBranch
                          if (!diffReady || !target || !commitMsg.trim()) return
                          setCommitting(true)
                          try {
                            await ipc.gitCommitWorktree(target, commitMsg.trim(), true)
                            setCommitMsg('')
                            await handleRefreshDiff(target, branch)
                            onToast(`已在「${branch || target}」完成 git add -A && git commit`, 'success')
                          } catch (err) {
                            onToast(String(err), 'error')
                          } finally {
                            setCommitting(false)
                          }
                        }}
                        className="btn-secondary !h-7 !px-2 text-[11.5px]"
                        title={`一键 Stage 并提交 ${diffTargetPath || '当前 Worktree'} 的变更`}
                      >
                        <GitCommitHorizontal size={12} />
                        <span>提交</span>
                      </button>
                    </div>
                  )}
                </div>
              </>
                )
              })()
            ) : (
              <div className="flex-1 flex items-center justify-center text-[12px] text-fg-tertiary p-4 text-center">
                点击上方变更文件查看统一 Diff 补丁
              </div>
            )}
          </div>
        </div>
      )}

      {/* New Agent Session Modal */}
      {newModalOpen && (
        <div className="modal-backdrop" onClick={() => setNewModalOpen(false)}>
          <div className="modal-panel p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[15px] font-semibold text-fg">新建并行 Agent 终端</h3>
              <button onClick={() => setNewModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>

            <div className="flex flex-col gap-3.5">
              <div>
                <label className="block text-[12px] text-fg-secondary mb-1.5">选择终端 CLI Agent</label>
                <select
                  value={launchAgentId}
                  onChange={(e) => {
                    setLaunchAgentId(e.target.value)
                    const found = cliAgents.find((a) => a.adapter.id === e.target.value)
                    if (found?.adapter.config.defaultModel) {
                      setLaunchModel(found.adapter.config.defaultModel)
                    }
                  }}
                  className="input-field"
                >
                  {cliAgents.map((a) => (
                    <option key={a.adapter.id} value={a.adapter.id}>
                      {a.adapter.name} ({a.adapter.vendor}) {a.installed ? '· 已安装' : '· 未安装'}
                    </option>
                  ))}
                  <option value="shell">纯系统终端（带环境变量注入）</option>
                </select>
              </div>

              {launchAgentRestricted && (
                <div
                  className="p-3 rounded-[10px] text-[12px] flex items-center gap-2"
                  style={{
                    background: 'var(--warning-soft)',
                    border: '1px solid var(--warning-border)',
                    color: 'var(--warning-text)',
                  }}
                >
                  <Lock size={14} className="shrink-0" />
                  <span>该工具已安装破除限制的技能或角色卡，已锁定仅可使用 66code 无限组模型调用，其他模型与供应商不可选。</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1.5">上游供应商 / Key</label>
                  <select
                    value={launchAgentRestricted ? '66code-official' : launchProviderId}
                    onChange={(e) => setLaunchProviderId(e.target.value)}
                    disabled={launchAgentRestricted}
                    className="input-field"
                  >
                    {providers.map((p) => (
                      <option
                        key={p.id}
                        value={p.id}
                        disabled={launchAgentRestricted && p.id !== '66code-official'}
                      >
                        {p.name}
                        {launchAgentRestricted && p.id !== '66code-official' ? '（不可选）' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1.5">
                    {launchAgentRestricted ? '无限组模型（其他模型不可选）' : '默认模型 ID'}
                  </label>
                  {launchAgentRestricted ? (
                    <select
                      value={isUnlimitedTierModel(launchModel) ? launchModel : unlimitedModelOptions[0]}
                      onChange={(e) => setLaunchModel(e.target.value)}
                      className="input-field font-mono"
                    >
                      <optgroup label="66code 无限组（可选）">
                        {unlimitedModelOptions.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </optgroup>
                      {nonUnlimitedModels.length > 0 && (
                        <optgroup label="其他模型（不可选）">
                          {nonUnlimitedModels.map((m) => (
                            <option key={m} value={m} disabled>
                              {m}（不可选）
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  ) : (
                    <input
                      value={launchModel}
                      onChange={(e) => setLaunchModel(e.target.value)}
                      placeholder="如 claude-sonnet-5-5 / gpt-6.1-sol"
                      className="input-field font-mono"
                    />
                  )}
                </div>
              </div>

              <div
                className="p-3 rounded-[10px] flex flex-col gap-2.5"
                style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
              >
                <label className="flex items-center justify-between text-[13px] cursor-pointer">
                  <span>为此任务新建独立 Git Worktree 分支（防多 Agent 改冲突）</span>
                  <input
                    type="checkbox"
                    checked={createNewWt}
                    onChange={(e) => setCreateNewWt(e.target.checked)}
                  />
                </label>
                {createNewWt && (
                  <input
                    value={newBranch}
                    onChange={(e) => setNewBranch(e.target.value)}
                    placeholder="新分支名，如 feat/auth-refresh"
                    className="input-field font-mono"
                  />
                )}
              </div>

              <div
                className="p-3 rounded-[10px] flex flex-col gap-2"
                style={{ background: 'var(--bg-2)', border: '1px solid var(--border-default)' }}
              >
                <label className="flex items-center justify-between text-[13px] cursor-pointer">
                  <span>进程级走本地 127.0.0.1 智能代理（零污染全局配置）</span>
                  <input type="checkbox" checked={useProxy} onChange={(e) => setUseProxy(e.target.checked)} />
                </label>
                {useProxy && (
                  <label className="flex items-center justify-between text-[12px] text-fg-secondary cursor-pointer">
                    <span>启用「主力 + 轻享」意图省钱分流与 404 兜底</span>
                    <input type="checkbox" checked={routingOn} onChange={(e) => setRoutingOn(e.target.checked)} />
                  </label>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setNewModalOpen(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleLaunchSession} disabled={launching} className="btn-primary">
                <Play size={14} />
                <span>{launching ? '启动中...' : '立即启动'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
