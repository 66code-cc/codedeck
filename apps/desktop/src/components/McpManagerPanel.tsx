import React, { useEffect, useState } from 'react'
import {
  Plus,
  Trash2,
  Play,
  Edit3,
  CheckCircle2,
  XCircle,
  X,
  Server,
} from 'lucide-react'
import { ipc } from '@/lib/ipc'
import type { DetectedAgentStatus, McpServerConfig, McpTestResult } from '@codedeck/shared/types'

interface McpManagerPanelProps {
  agents: DetectedAgentStatus[]
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export const McpManagerPanel: React.FC<McpManagerPanelProps> = ({ agents, onToast }) => {
  const [servers, setServers] = useState<McpServerConfig[]>([])
  const [testMap, setTestMap] = useState<Record<string, McpTestResult>>({})
  const [testingSlug, setTestingSlug] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)

  // Editor form state
  const [editId, setEditId] = useState('')
  const [slug, setSlug] = useState('')
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<'stdio' | 'http' | 'sse'>('stdio')
  const [command, setCommand] = useState('npx')
  const [argsText, setArgsText] = useState('-y mcp-openai-image')
  const [url, setUrl] = useState('')
  const [envText, setEnvText] = useState('OPENAI_BASE_URL=https://api.66code.cc/v1')
  const [selectedAgents, setSelectedAgents] = useState<string[]>(['claude-code', 'codex', 'cursor-ide'])

  const mcpCapableAgents = agents.filter((a) => Boolean(a.adapter.assets.mcpConfigPath))

  const loadServers = async () => {
    setServers(await ipc.listMcpServers())
  }

  useEffect(() => {
    void loadServers()
  }, [])

  const openCreate = () => {
    setEditId('')
    setSlug('')
    setName('')
    setTransport('stdio')
    setCommand('npx')
    setArgsText('-y ')
    setUrl('')
    setEnvText('')
    setSelectedAgents(['claude-code', 'codex', 'cursor-ide'])
    setModalOpen(true)
  }

  const openEdit = (s: McpServerConfig) => {
    setEditId(s.id)
    setSlug(s.slug)
    setName(s.name)
    setTransport(s.transport)
    setCommand(s.command || 'npx')
    setArgsText(s.args.join(' '))
    setUrl(s.url || '')
    setEnvText(
      Object.entries(s.transport === 'stdio' ? s.env : s.headers)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n'),
    )
    setSelectedAgents(s.syncedAgents)
    setModalOpen(true)
  }

  const parseKvLines = (raw: string): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const line of raw.split('\n')) {
      const idx = line.indexOf('=')
      if (idx > 0) {
        const k = line.slice(0, idx).trim()
        const v = line.slice(idx + 1).trim()
        if (k) out[k] = v
      }
    }
    return out
  }

  const handleSave = async () => {
    const cleanSlug = slug.trim() || name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    if (!cleanSlug || !name.trim()) {
      onToast('请填写 MCP 名称与英文标识 (slug)', 'error')
      return
    }
    const kv = parseKvLines(envText)
    const payload: McpServerConfig = {
      id: editId || `mcp-${Date.now()}`,
      slug: cleanSlug,
      name: name.trim(),
      transport,
      command: transport === 'stdio' ? command.trim() || 'npx' : null,
      args: transport === 'stdio' ? argsText.split(/\s+/).filter(Boolean) : [],
      env: transport === 'stdio' ? kv : {},
      url: transport !== 'stdio' ? url.trim() : null,
      headers: transport !== 'stdio' ? kv : {},
      enabled: true,
      syncedAgents: selectedAgents,
      updatedAt: Math.floor(Date.now() / 1000),
    }
    try {
      const paths = await ipc.saveMcpServer(payload)
      setModalOpen(false)
      await loadServers()
      onToast(`MCP 已保存并同步到 ${paths.length} 个配置文件（含 JSON 与 Codex TOML）`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleToggle = async (s: McpServerConfig) => {
    try {
      await ipc.toggleMcpServer(s.slug, !s.enabled)
      await loadServers()
      onToast(`${s.name} 已${!s.enabled ? '启用并写入配置' : '停用并从目标配置移出'}`, 'success')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleDelete = async (s: McpServerConfig) => {
    try {
      await ipc.deleteMcpServer(s.slug)
      await loadServers()
      onToast(`已删除 MCP ${s.name} 并清理各端配置`, 'info')
    } catch (err) {
      onToast(String(err), 'error')
    }
  }

  const handleTest = async (s: McpServerConfig) => {
    setTestingSlug(s.slug)
    try {
      const res = await ipc.testMcpServer(s)
      setTestMap((prev) => ({ ...prev, [s.slug]: res }))
      onToast(res.message, res.ok ? 'success' : 'error')
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setTestingSlug(null)
    }
  }

  const toggleTargetAgent = (id: string) => {
    setSelectedAgents((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="surface-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14.5px] font-semibold text-fg flex items-center gap-2">
            <Server size={15} style={{ color: 'var(--brand)' }} />
            可视化 MCP 统一治理（JSON + Codex TOML 自动双格式同步）
          </h2>
          <p className="text-[12px] text-fg-secondary mt-0.5">
            新增、开关或删除一次，自动同步至 Claude Code（JSON）、Codex（<code className="font-mono">~/.codex/config.toml</code>）、Cursor、Windsurf、OpenCode 等配置文件。
          </p>
        </div>
        <button onClick={openCreate} className="btn-primary">
          <Plus size={14} />
          <span>新增 MCP 服务器</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {servers.map((s) => {
          const probe = testMap[s.slug]
          const isTesting = testingSlug === s.slug
          return (
            <div key={s.slug} className="surface-card p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-semibold text-fg truncate">{s.name}</span>
                      <span
                        className="badge-pill font-mono uppercase"
                        style={{ background: 'var(--neutral-soft)', color: 'var(--text-secondary)' }}
                      >
                        {s.transport}
                      </span>
                    </div>
                    <div className="font-mono text-[11.5px] text-fg-tertiary mt-1 truncate">
                      {s.transport === 'stdio'
                        ? `${s.command || ''} ${s.args.join(' ')}`
                        : s.url || '—'}
                    </div>
                  </div>
                  <label className="flex items-center gap-1.5 text-[12px] text-fg-secondary cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      onChange={() => void handleToggle(s)}
                    />
                    <span>{s.enabled ? '已启用' : '已停用'}</span>
                  </label>
                </div>

                {/* Synced targets including TOML badge for Codex */}
                <div className="flex flex-wrap gap-1.5 mt-2.5">
                  {s.syncedAgents.map((aid) => (
                    <span
                      key={aid}
                      className="badge-pill font-mono"
                      style={{
                        background: aid === 'codex' ? 'var(--brand-soft)' : 'var(--bg-3)',
                        color: aid === 'codex' ? 'var(--accent-text)' : 'var(--text-secondary)',
                      }}
                    >
                      {aid === 'codex' ? 'codex (TOML)' : aid}
                    </span>
                  ))}
                </div>

                {probe && (
                  <div
                    className="mt-2.5 p-2.5 rounded-[8px] text-[12px] flex flex-col gap-1"
                    style={{
                      background: probe.ok ? 'var(--success-soft)' : 'var(--danger-soft)',
                      color: probe.ok ? 'var(--success-text)' : 'var(--danger-text)',
                    }}
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      {probe.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                      <span>{probe.message}</span>
                    </div>
                    {probe.tools.length > 0 && (
                      <div className="font-mono text-[11px] opacity-90 truncate">
                        工具列表: {probe.tools.slice(0, 6).join(', ')}
                        {probe.tools.length > 6 ? ` (+${probe.tools.length - 6})` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                <button
                  onClick={() => void handleTest(s)}
                  disabled={isTesting}
                  className="btn-secondary !h-7 !px-2.5 text-[12px]"
                >
                  <Play size={12} />
                  <span>{isTesting ? '握手中...' : '测试连通'}</span>
                </button>
                <button onClick={() => openEdit(s)} className="btn-secondary !h-7 !px-2.5 text-[12px]">
                  <Edit3 size={12} />
                  <span>编辑</span>
                </button>
                <button onClick={() => void handleDelete(s)} className="btn-ghost !h-7 !w-7 !p-0">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          )
        })}

        {servers.length === 0 && (
          <div className="surface-card p-8 col-span-full text-center text-[13px] text-fg-tertiary">
            还没有配置 MCP 服务器，点击右上角「新增 MCP 服务器」或在广场中一键安装。
          </div>
        )}
      </div>

      {/* Add / Edit MCP Modal */}
      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="modal-panel p-5 max-w-[560px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[15px] font-semibold text-fg">
                {editId ? '编辑 MCP 服务器' : '新增 MCP 服务器'}
              </h3>
              <button onClick={() => setModalOpen(false)} className="btn-ghost !h-7 !w-7 !p-0">
                <X size={15} />
              </button>
            </div>

            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">显示名称</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} className="input-field" placeholder="如 66code 生图 MCP" />
                </div>
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">英文标识 (slug)</label>
                  <input value={slug} onChange={(e) => setSlug(e.target.value)} className="input-field font-mono" placeholder="mcp-openai-image" />
                </div>
              </div>

              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">传输协议</label>
                <select
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as 'stdio' | 'http' | 'sse')}
                  className="input-field"
                >
                  <option value="stdio">stdio（本地命令，如 npx / uvx）</option>
                  <option value="http">Streamable HTTP（远程 MCP 地址）</option>
                  <option value="sse">SSE（远程事件流地址）</option>
                </select>
              </div>

              {transport === 'stdio' ? (
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[12px] text-fg-secondary mb-1">命令</label>
                    <input value={command} onChange={(e) => setCommand(e.target.value)} className="input-field font-mono" placeholder="npx" />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[12px] text-fg-secondary mb-1">参数（空格分隔）</label>
                    <input value={argsText} onChange={(e) => setArgsText(e.target.value)} className="input-field font-mono" placeholder="-y mcp-openai-image" />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-[12px] text-fg-secondary mb-1">远程 URL</label>
                  <input value={url} onChange={(e) => setUrl(e.target.value)} className="input-field font-mono" placeholder="https://mcp.example.com/mcp" />
                </div>
              )}

              <div>
                <label className="block text-[12px] text-fg-secondary mb-1">
                  {transport === 'stdio' ? '环境变量（每行 KEY=VALUE）' : 'HTTP 请求头（每行 KEY=VALUE）'}
                </label>
                <textarea
                  rows={3}
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  placeholder="OPENAI_BASE_URL=https://api.66code.cc/v1"
                  className="w-full p-2.5 rounded-[8px] font-mono text-[12px] outline-none"
                  style={{ background: 'var(--bg-3)', border: '1px solid var(--border-default)' }}
                />
              </div>

              <div>
                <label className="block text-[12px] text-fg-secondary mb-1.5">同步到哪些 Agent（自动区分 JSON / TOML 格式）</label>
                <div className="flex flex-wrap gap-1.5">
                  {mcpCapableAgents.map((a) => {
                    const checked = selectedAgents.includes(a.adapter.id)
                    const isToml = a.adapter.assets.mcpConfigPath?.endsWith('.toml')
                    return (
                      <button
                        key={a.adapter.id}
                        type="button"
                        onClick={() => toggleTargetAgent(a.adapter.id)}
                        className="px-2.5 h-7 rounded-[7px] text-[12px] cursor-pointer transition-colors"
                        style={{
                          background: checked ? 'var(--select-bg)' : 'var(--bg-3)',
                          color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                          border: `1px solid ${checked ? 'var(--brand)' : 'var(--border-subtle)'}`,
                        }}
                      >
                        {a.adapter.name}
                        {isToml ? ' · TOML' : ''}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setModalOpen(false)} className="btn-secondary">
                取消
              </button>
              <button onClick={handleSave} className="btn-primary">
                保存并同步各端
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
