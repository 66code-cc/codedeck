import React, { useEffect, useMemo, useState } from 'react'
import {
  Check,
  Image as ImageIcon,
  Loader2,
  Mic,
  Plus,
  Radar,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { ipc, type ModelCatalogEntry, type ProbedModelInfo } from '@/lib/ipc'

interface KeyModelCatalogModalProps {
  open: boolean
  scopeId: string
  title: string
  baseUrl?: string
  apiKey?: string
  apiFormat?: string
  onClose: () => void
  onSaved?: (entries: ModelCatalogEntry[]) => void
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const CONTEXT_PRESETS: Array<{ label: string; value: number }> = [
  { label: '128K', value: 128_000 },
  { label: '200K', value: 200_000 },
  { label: '272K', value: 272_000 },
  { label: '400K', value: 400_000 },
  { label: '1M', value: 1_000_000 },
]

const REASONING_LEVEL_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'none', label: '关闭' },
  { id: 'minimal', label: '极低' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
  { id: 'xhigh', label: '超高' },
  { id: 'max', label: '极限' },
  { id: 'ultra', label: '极深' },
]

function makeDefaultEntry(modelId: string, probed?: ProbedModelInfo, isFirst = false): ModelCatalogEntry {
  if (probed) {
    return {
      model: probed.id,
      displayName: null,
      contextWindow: probed.suggestedContextWindow,
      reasoningLevels: [...probed.suggestedReasoningLevels],
      defaultReasoningLevel: probed.suggestedDefaultReasoning,
      imageInput: probed.suggestedImageInput,
      audioInput: false,
      isDefault: isFirst,
    }
  }
  const lower = modelId.toLowerCase()
  const ctx = lower.includes('gemini')
    ? 1_000_000
    : lower.includes('gpt-6') || lower.includes('gpt-5')
      ? 272_000
      : lower.includes('deepseek')
        ? 128_000
        : 200_000
  const levels =
    lower.includes('gpt-6') || lower.includes('gpt-5')
      ? ['low', 'medium', 'high', 'xhigh']
      : ['none', 'low', 'medium', 'high']
  return {
    model: modelId.trim(),
    displayName: null,
    contextWindow: ctx,
    reasoningLevels: levels,
    defaultReasoningLevel: 'high',
    imageInput: !lower.includes('deepseek-r1') && !lower.includes('deepseek-reasoner'),
    audioInput: false,
    isDefault: isFirst,
  }
}

export const KeyModelCatalogModal: React.FC<KeyModelCatalogModalProps> = ({
  open,
  scopeId,
  title,
  baseUrl,
  apiKey,
  apiFormat,
  onClose,
  onSaved,
  onToast,
}) => {
  const [entries, setEntries] = useState<ModelCatalogEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [syncingCodex, setSyncingCodex] = useState(false)

  // Probing state
  const [probing, setProbing] = useState(false)
  const [includeNonChat, setIncludeNonChat] = useState(false)
  const [probedModels, setProbedModels] = useState<ProbedModelInfo[]>([])
  const [probeSearch, setProbeSearch] = useState('')
  const [manualModel, setManualModel] = useState('')

  useEffect(() => {
    if (!open) return
    setLoading(true)
    setProbedModels([])
    setProbeSearch('')
    void ipc
      .getModelCatalog(scopeId)
      .then((list) => setEntries(list))
      .catch(() => setEntries([]))
      .finally(() => setLoading(false))
  }, [open, scopeId])

  const selectedIdSet = useMemo(() => new Set(entries.map((e) => e.model)), [entries])

  const filteredProbed = useMemo(() => {
    const q = probeSearch.trim().toLowerCase()
    if (!q) return probedModels
    return probedModels.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.ownedBy || '').toLowerCase().includes(q),
    )
  }, [probedModels, probeSearch])

  const handleProbe = async () => {
    setProbing(true)
    try {
      const list = await ipc.probeProviderModels({
        providerId: scopeId,
        baseUrl,
        apiKey,
        apiFormat,
        includeNonChat,
      })
      setProbedModels(list)
      if (list.length === 0) {
        onToast('探测成功但未返回可用模型，请检查该 Key 的模型权限', 'info')
      } else {
        onToast(`已探测到 ${list.length} 个可用模型，点击下方标签即可加入清单`, 'success')
      }
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setProbing(false)
    }
  }

  const toggleProbedModel = (pm: ProbedModelInfo) => {
    setEntries((prev) => {
      if (prev.some((e) => e.model === pm.id)) {
        const next = prev.filter((e) => e.model !== pm.id)
        if (next.length > 0 && !next.some((e) => e.isDefault)) {
          next[0] = { ...next[0], isDefault: true }
        }
        return next
      }
      return [...prev, makeDefaultEntry(pm.id, pm, prev.length === 0)]
    })
  }

  const handleAddFlagshipBatch = () => {
    const keywords = ['gpt-6', 'claude-sonnet', 'claude-opus', 'gemini', 'deepseek']
    const picks = probedModels.filter((m) =>
      keywords.some((kw) => m.id.toLowerCase().includes(kw)),
    )
    const toAdd = (picks.length > 0 ? picks : probedModels).slice(0, 8)
    setEntries((prev) => {
      const existing = new Set(prev.map((e) => e.model))
      const added = toAdd
        .filter((m) => !existing.has(m.id))
        .map((m, i) => makeDefaultEntry(m.id, m, prev.length === 0 && i === 0))
      return [...prev, ...added]
    })
  }

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault()
    const id = manualModel.trim()
    if (!id) return
    if (selectedIdSet.has(id)) {
      onToast(`模型 ${id} 已在清单中`, 'info')
      return
    }
    setEntries((prev) => [...prev, makeDefaultEntry(id, undefined, prev.length === 0)])
    setManualModel('')
  }

  const updateEntry = (modelId: string, patch: Partial<ModelCatalogEntry>) => {
    setEntries((prev) =>
      prev.map((item) => {
        if (item.model !== modelId) return item
        const next = { ...item, ...patch }
        if (patch.reasoningLevels) {
          const ordered = REASONING_LEVEL_OPTIONS.map((o) => o.id).filter((id) =>
            patch.reasoningLevels!.includes(id),
          )
          next.reasoningLevels = ordered.length > 0 ? ordered : ['none', 'high']
          if (!next.reasoningLevels.includes(next.defaultReasoningLevel)) {
            next.defaultReasoningLevel = next.reasoningLevels[next.reasoningLevels.length - 1]
          }
        }
        return next
      }),
    )
  }

  const setDefaultModel = (modelId: string) => {
    setEntries((prev) => prev.map((e) => ({ ...e, isDefault: e.model === modelId })))
  }

  const toggleReasoningLevel = (entry: ModelCatalogEntry, levelId: string) => {
    const has = entry.reasoningLevels.includes(levelId)
    const nextLevels = has
      ? entry.reasoningLevels.filter((l) => l !== levelId)
      : [...entry.reasoningLevels, levelId]
    if (nextLevels.length === 0) return
    updateEntry(entry.model, { reasoningLevels: nextLevels })
  }

  const removeEntry = (modelId: string) => {
    setEntries((prev) => {
      const next = prev.filter((e) => e.model !== modelId)
      if (next.length > 0 && !next.some((e) => e.isDefault)) {
        next[0] = { ...next[0], isDefault: true }
      }
      return next
    })
  }

  const handleSave = async (alsoSyncCodex: boolean) => {
    setSaving(true)
    if (alsoSyncCodex) setSyncingCodex(true)
    try {
      const saved = await ipc.saveModelCatalog(scopeId, entries)
      setEntries(saved)
      onSaved?.(saved)
      if (alsoSyncCodex) {
        const defModel = saved.find((e) => e.isDefault)?.model || saved[0]?.model
        try {
          await ipc.applyAgentConfig({
            agentId: 'codex',
            providerId: scopeId,
            model: defModel,
            useLocalProxy: false,
          })
          onToast(`已保存 ${saved.length} 个模型配置并写入 Codex 模型目录`, 'success')
        } catch (syncErr) {
          onToast(`模型配置已保存，但同步 Codex 失败：${String(syncErr)}`, 'info')
        }
      } else {
        onToast(`已保存 ${saved.length} 个模型配置（一键启动工具时将自动生效）`, 'success')
      }
      onClose()
    } catch (err) {
      onToast(String(err), 'error')
    } finally {
      setSaving(false)
      setSyncingCodex(false)
    }
  }

  if (!open) return null

  const defaultEntry = entries.find((e) => e.isDefault) || entries[0]

  return (
    <div
      className="modal-backdrop p-4"
      onClick={() => !saving && onClose()}
    >
      <div
        className="modal-panel !max-w-[820px] w-full max-h-[86vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-6 py-4 flex items-center justify-between gap-4 shrink-0"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h2 className="text-[15.5px] font-semibold text-fg truncate">
              配置 Key 可用模型与能力 · {title}
            </h2>
            <p className="text-[12px] text-fg-secondary mt-0.5 truncate">
              探测当前 Key 可用模型，并为每个模型设置上下文窗口、推理深度与图片输入，一键写入 Codex / DSH / OpenCode 等工具
            </p>
          </div>
          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="btn-ghost !h-8 !w-8 !p-0 shrink-0"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        {/* Probe & Add toolbar */}
        <div
          className="px-6 py-3.5 flex flex-wrap items-center gap-2.5 shrink-0"
          style={{ background: 'var(--bg-1)', borderBottom: '1px solid var(--border-subtle)' }}
        >
          <button
            type="button"
            onClick={() => void handleProbe()}
            disabled={probing}
            className="btn-primary !h-8 text-[12.5px]"
          >
            {probing ? <Loader2 size={13} className="animate-spin" /> : <Radar size={13} />}
            <span>{probing ? '探测中...' : '探测可用模型'}</span>
          </button>

          <label className="inline-flex items-center gap-1.5 text-[12px] text-fg-secondary cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={includeNonChat}
              onChange={(e) => setIncludeNonChat(e.target.checked)}
            />
            <span>含生图/向量</span>
          </label>

          <form onSubmit={handleManualAdd} className="flex items-center gap-1.5 ml-auto">
            <input
              value={manualModel}
              onChange={(e) => setManualModel(e.target.value)}
              placeholder="手动输入模型 ID，如 gpt-6.2-sol"
              className="input-field !h-8 !w-56 font-mono text-[12px]"
            />
            <button type="submit" className="btn-secondary !h-8 text-[12.5px]">
              <Plus size={13} />
              <span>添加</span>
            </button>
          </form>
        </div>

        {/* Main scrollable body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 flex flex-col gap-4">
          {/* Probed models picker */}
          {probedModels.length > 0 && (
            <div
              className="rounded-[10px] p-3.5 flex flex-col gap-2.5"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[12.5px] font-medium text-fg">
                  <Sparkles size={13} style={{ color: 'var(--brand)' }} />
                  <span className="num">探测到 {probedModels.length} 个可用模型（点击勾选加入下方配置）</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search
                      size={12}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-tertiary pointer-events-none"
                    />
                    <input
                      value={probeSearch}
                      onChange={(e) => setProbeSearch(e.target.value)}
                      placeholder="筛选模型..."
                      className="input-field !h-7 !pl-7 !w-44 text-[12px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddFlagshipBatch}
                    className="btn-secondary !h-7 text-[12px]"
                  >
                    一键加入主力
                  </button>
                </div>
              </div>
              <div className="max-h-36 overflow-y-auto flex flex-wrap gap-1.5 pt-0.5">
                {filteredProbed.map((pm) => {
                  const picked = selectedIdSet.has(pm.id)
                  return (
                    <button
                      key={pm.id}
                      type="button"
                      onClick={() => toggleProbedModel(pm)}
                      className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[7px] font-mono text-[11.5px] cursor-pointer transition-colors"
                      style={{
                        background: picked ? 'var(--select-bg)' : 'var(--bg-3)',
                        border: `1px solid ${picked ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                        color: picked ? 'var(--accent-text)' : 'var(--text-secondary)',
                      }}
                    >
                      {picked && <Check size={11} />}
                      <span>{pm.id}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Configured catalog list */}
          {loading ? (
            <div className="py-12 text-center text-[13px] text-fg-tertiary">正在加载模型配置...</div>
          ) : entries.length === 0 ? (
            <div
              className="py-10 px-6 rounded-[10px] text-center"
              style={{ background: 'var(--bg-1)', border: '1px dashed var(--border-default)' }}
            >
              <div className="text-[13.5px] font-medium text-fg">尚未配置自定义模型目录</div>
              <p className="text-[12px] text-fg-secondary mt-1">
                点击左上角「探测可用模型」一键拉取当前 Key 可用模型，或手动输入模型 ID；留空则使用客户端默认模型。
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {entries.map((entry) => (
                <div
                  key={entry.model}
                  className="rounded-[10px] p-4 flex flex-col gap-3.5"
                  style={{
                    background: 'var(--bg-2)',
                    border: `1px solid ${entry.isDefault ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                  }}
                >
                  {/* Row 1: Model ID + Default + Display name + Remove */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => setDefaultModel(entry.model)}
                        title="设为默认模型"
                        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] text-[12px] font-medium cursor-pointer transition-colors"
                        style={{
                          background: entry.isDefault ? 'var(--accent-soft)' : 'var(--bg-3)',
                          color: entry.isDefault ? 'var(--accent-text)' : 'var(--text-tertiary)',
                        }}
                      >
                        <Star size={12} fill={entry.isDefault ? 'currentColor' : 'none'} />
                        <span>{entry.isDefault ? '默认' : '设默认'}</span>
                      </button>
                      <span className="font-mono text-[13.5px] font-semibold text-fg truncate">
                        {entry.model}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        value={entry.displayName || ''}
                        onChange={(e) => updateEntry(entry.model, { displayName: e.target.value || null })}
                        placeholder="显示别名（可选）"
                        className="input-field !h-7 !w-40 text-[12px]"
                      />
                      <button
                        type="button"
                        onClick={() => removeEntry(entry.model)}
                        className="btn-ghost !h-7 !w-7 !p-0 text-fg-tertiary hover:text-[var(--danger-text)]"
                        title="移除模型"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Context Window / Reasoning Depth / Image & Audio Input */}
                  <div
                    className="pt-3 grid grid-cols-1 md:grid-cols-12 gap-3.5"
                    style={{ borderTop: '1px solid var(--border-subtle)' }}
                  >
                    {/* Context Window (4 cols) */}
                    <div className="md:col-span-4 flex flex-col gap-1.5">
                      <div className="flex items-center justify-between text-[11.5px] text-fg-secondary">
                        <span>上下文窗口</span>
                        <span className="font-mono text-fg-tertiary num">
                          {Math.round(entry.contextWindow / 1000)}K
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {CONTEXT_PRESETS.map((p) => {
                          const active = entry.contextWindow === p.value
                          return (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => updateEntry(entry.model, { contextWindow: p.value })}
                              className="px-2 h-6 rounded-[6px] font-mono text-[11px] cursor-pointer transition-colors num"
                              style={{
                                background: active ? 'var(--select-bg)' : 'var(--bg-3)',
                                border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                                color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                              }}
                            >
                              {p.label}
                            </button>
                          )
                        })}
                      </div>
                      <input
                        type="number"
                        min={4096}
                        max={4000000}
                        step={1000}
                        value={entry.contextWindow}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v) && v >= 4096) {
                            updateEntry(entry.model, { contextWindow: Math.round(v) })
                          }
                        }}
                        className="input-field !h-7 font-mono text-[12px] num"
                      />
                    </div>

                    {/* Reasoning Depth (5 cols) */}
                    <div className="md:col-span-5 flex flex-col gap-1.5">
                      <div className="flex items-center justify-between text-[11.5px] text-fg-secondary">
                        <span>推理深度档位</span>
                        <label className="inline-flex items-center gap-1.5">
                          <span className="text-fg-tertiary">默认</span>
                          <select
                            value={entry.defaultReasoningLevel}
                            onChange={(e) =>
                              updateEntry(entry.model, { defaultReasoningLevel: e.target.value })
                            }
                            className="rounded-[5px] px-1.5 h-5 text-[11px] font-mono outline-none"
                            style={{
                              background: 'var(--bg-3)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {entry.reasoningLevels.map((lvl) => (
                              <option key={lvl} value={lvl}>
                                {REASONING_LEVEL_OPTIONS.find((o) => o.id === lvl)?.label || lvl} ({lvl})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {REASONING_LEVEL_OPTIONS.map((opt) => {
                          const on = entry.reasoningLevels.includes(opt.id)
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => toggleReasoningLevel(entry, opt.id)}
                              className="px-2 h-6 rounded-[6px] text-[11px] cursor-pointer transition-colors"
                              style={{
                                background: on ? 'var(--select-bg)' : 'var(--bg-3)',
                                border: `1px solid ${on ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                                color: on ? 'var(--accent-text)' : 'var(--text-tertiary)',
                              }}
                            >
                              {opt.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    {/* Input Modalities: Image & Audio (3 cols) */}
                    <div className="md:col-span-3 flex flex-col gap-1.5">
                      <span className="text-[11.5px] text-fg-secondary">多模态输入</span>
                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateEntry(entry.model, { imageInput: !entry.imageInput })}
                          className="h-7 px-2.5 rounded-[7px] text-[12px] flex items-center justify-between cursor-pointer transition-colors"
                          style={{
                            background: entry.imageInput ? 'var(--select-bg)' : 'var(--bg-3)',
                            border: `1px solid ${entry.imageInput ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                            color: entry.imageInput ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <ImageIcon size={12} />
                            <span>图片输入</span>
                          </span>
                          <span className="text-[11px]">{entry.imageInput ? '开启' : '关闭'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => updateEntry(entry.model, { audioInput: !entry.audioInput })}
                          className="h-7 px-2.5 rounded-[7px] text-[12px] flex items-center justify-between cursor-pointer transition-colors"
                          style={{
                            background: entry.audioInput ? 'var(--select-bg)' : 'var(--bg-3)',
                            border: `1px solid ${entry.audioInput ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                            color: entry.audioInput ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Mic size={12} />
                            <span>音频输入</span>
                          </span>
                          <span className="text-[11px]">{entry.audioInput ? '开启' : '关闭'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0"
          style={{ borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-1)' }}
        >
          <div className="text-[12px] text-fg-secondary num">
            {entries.length > 0
              ? `已配置 ${entries.length} 个模型 · 默认 ${defaultEntry?.model}`
              : '未限定模型（沿用工具内置默认模型列表）'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="btn-ghost !h-8 text-[12.5px]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(false)}
              className="btn-secondary !h-8 text-[12.5px]"
            >
              仅保存
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(true)}
              className="btn-primary !h-8 text-[12.5px]"
            >
              {syncingCodex ? <Loader2 size={13} className="animate-spin" /> : null}
              <span>保存并同步到 Codex</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
