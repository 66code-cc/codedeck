import React, { useEffect, useMemo, useState } from 'react'
import {
  Check,
  Image as ImageIcon,
  Loader2,
  Mic,
  Plus,
  Radar,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import {
  inferOfficialSpecLocal,
  ipc,
  type CodexOwnershipStatus,
  type ModelCatalogEntry,
  type ProbedModelInfo,
} from '@/lib/ipc'
import { useI18n } from '@/lib/i18n'
import { CodexExternalGuardModal } from '@/components/CodexExternalGuardModal'

interface KeyModelCatalogModalProps {
  open: boolean
  scopeId: string
  providerId?: string
  keyId?: number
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
  { label: '500K', value: 500_000 },
  { label: '872K', value: 872_000 },
  { label: '1M', value: 1_048_576 },
]

const REASONING_LEVEL_OPTIONS: Array<{ id: string; zh: string; en: string }> = [
  { id: 'none', zh: '关闭', en: 'Off' },
  { id: 'minimal', zh: '极低', en: 'Min' },
  { id: 'low', zh: '低', en: 'Low' },
  { id: 'medium', zh: '中', en: 'Med' },
  { id: 'high', zh: '高', en: 'High' },
  { id: 'xhigh', zh: '超高', en: 'XHigh' },
  { id: 'max', zh: '极限', en: 'Max' },
  { id: 'ultra', zh: '极深', en: 'Ultra' },
  { id: 'persistent', zh: '持续 ∞', en: 'Persistent ∞' },
]

function formatCtx(ctx: number): string {
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(ctx % 1_000_000 === 0 ? 0 : 1)}M`
  return `${Math.round(ctx / 1000)}K`
}

export function makeDefaultCatalogEntry(
  modelId: string,
  probed?: ProbedModelInfo,
  isFirst = false,
): ModelCatalogEntry {
  const official = inferOfficialSpecLocal(modelId)
  if (probed) {
    return {
      model: probed.id,
      displayName: null,
      followOfficialDefaults: true,
      contextWindow: probed.suggestedContextWindow || official.contextWindow,
      reasoningLevels: [...(probed.suggestedReasoningLevels || official.reasoningLevels)],
      defaultReasoningLevel: probed.suggestedDefaultReasoning || official.defaultReasoningLevel,
      imageInput: probed.suggestedImageInput ?? official.imageInput,
      audioInput: probed.suggestedAudioInput ?? official.audioInput,
      isDefault: isFirst,
    }
  }
  return {
    model: modelId.trim(),
    displayName: null,
    followOfficialDefaults: true,
    contextWindow: official.contextWindow,
    reasoningLevels: [...official.reasoningLevels],
    defaultReasoningLevel: official.defaultReasoningLevel,
    imageInput: official.imageInput,
    audioInput: official.audioInput,
    isDefault: isFirst,
  }
}

export const KeyModelCatalogModal: React.FC<KeyModelCatalogModalProps> = ({
  open,
  scopeId,
  providerId,
  keyId,
  title,
  baseUrl,
  apiKey,
  apiFormat,
  onClose,
  onSaved,
  onToast,
}) => {
  const effectiveProviderId =
    providerId || (scopeId.startsWith('66code-key:') ? '66code-official' : scopeId)
  const { locale, pick } = useI18n()
  const [entries, setEntries] = useState<ModelCatalogEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [syncingCodex, setSyncingCodex] = useState(false)
  const [externalGuardStatus, setExternalGuardStatus] = useState<CodexOwnershipStatus | null>(null)
  const [cleaningGuard, setCleaningGuard] = useState(false)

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
      .then((list) =>
        setEntries(
          list.map((item) => {
            const follow = item.followOfficialDefaults ?? true
            if (follow) {
              const spec = inferOfficialSpecLocal(item.model)
              return {
                ...item,
                followOfficialDefaults: true,
                contextWindow: spec.contextWindow,
                reasoningLevels: [...spec.reasoningLevels],
                defaultReasoningLevel: spec.defaultReasoningLevel,
                imageInput: spec.imageInput,
                audioInput: spec.audioInput,
              }
            }
            return { ...item, followOfficialDefaults: false }
          }),
        ),
      )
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
        providerId: effectiveProviderId,
        baseUrl,
        apiKey,
        apiFormat,
        includeNonChat,
      })
      setProbedModels(list)
      if (list.length === 0) {
        onToast(
          pick(
            '探测成功但未返回可用模型，请检查该 Key 的模型权限',
            'Probe succeeded with 0 models. Check key permissions.',
          ),
          'info',
        )
      } else {
        onToast(
          pick(
            `已探测到 ${list.length} 个可用模型，点击下方标签即可加入清单`,
            `Probed ${list.length} models. Click tags below to add them.`,
          ),
          'success',
        )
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
      return [...prev, makeDefaultCatalogEntry(pm.id, pm, prev.length === 0)]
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
        .map((m, i) => makeDefaultCatalogEntry(m.id, m, prev.length === 0 && i === 0))
      return [...prev, ...added]
    })
  }

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault()
    const id = manualModel.trim()
    if (!id) return
    if (selectedIdSet.has(id)) {
      onToast(pick(`模型 ${id} 已在清单中`, `Model ${id} is already in the list`), 'info')
      return
    }
    setEntries((prev) => [...prev, makeDefaultCatalogEntry(id, undefined, prev.length === 0)])
    setManualModel('')
  }

  const updateEntry = (modelId: string, patch: Partial<ModelCatalogEntry>) => {
    setEntries((prev) =>
      prev.map((item) => {
        if (item.model !== modelId) return item
        const next = { ...item, ...patch }
        if (patch.followOfficialDefaults === true) {
          const spec = inferOfficialSpecLocal(item.model)
          next.contextWindow = spec.contextWindow
          next.reasoningLevels = [...spec.reasoningLevels]
          next.defaultReasoningLevel = spec.defaultReasoningLevel
          next.imageInput = spec.imageInput
          next.audioInput = spec.audioInput
        } else if (patch.reasoningLevels) {
          const ordered = REASONING_LEVEL_OPTIONS.map((o) => o.id).filter((id) =>
            patch.reasoningLevels!.includes(id),
          )
          next.reasoningLevels = ordered.length > 0 ? ordered : ['none', 'high']
          if (!next.reasoningLevels.includes(next.defaultReasoningLevel)) {
            const nonPersistent = [...next.reasoningLevels].reverse().find((l) => l !== 'persistent')
            next.defaultReasoningLevel =
              nonPersistent || next.reasoningLevels[next.reasoningLevels.length - 1]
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
    updateEntry(entry.model, { followOfficialDefaults: false, reasoningLevels: nextLevels })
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

  const handleSave = async (alsoSyncCodex: boolean, bypassExternalGuard = false) => {
    if (alsoSyncCodex && !bypassExternalGuard) {
      try {
        const ownership = await ipc.inspectCodexOwnership()
        if (ownership.ownership === 'external') {
          setExternalGuardStatus(ownership)
          return
        }
      } catch {
        // non-blocking
      }
    }
    setSaving(true)
    if (alsoSyncCodex) setSyncingCodex(true)
    try {
      const saved = await ipc.saveModelCatalog(scopeId, entries)
      setEntries(saved)
      onSaved?.(saved)
      if (alsoSyncCodex) {
        const defModel = saved.find((e) => e.isDefault)?.model || saved[0]?.model
        try {
          if (effectiveProviderId === '66code-official' && keyId && apiKey) {
            await ipc.selectActive66codeKey(keyId, apiKey)
          }
          await ipc.applyAgentConfig({
            agentId: 'codex',
            providerId: effectiveProviderId,
            model: defModel,
            useLocalProxy: false,
          })
          onToast(
            pick(
              `已保存 ${saved.length} 个模型配置并写入 Codex 模型目录`,
              `Saved ${saved.length} models and synced to Codex catalog`,
            ),
            'success',
          )
        } catch (syncErr) {
          onToast(
            pick(
              `模型配置已保存，但同步 Codex 失败：${String(syncErr)}`,
              `Saved models, but Codex sync failed: ${String(syncErr)}`,
            ),
            'info',
          )
        }
      } else {
        onToast(
          pick(
            `已保存 ${saved.length} 个模型配置（一键启动工具时将自动生效）`,
            `Saved ${saved.length} models (applied automatically on launch)`,
          ),
          'success',
        )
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
    <div className="modal-backdrop p-4" onClick={() => !saving && onClose()}>
      <div
        className="modal-panel !max-w-[840px] w-full max-h-[86vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-6 py-4 flex items-center justify-between gap-4 shrink-0"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h2 className="text-[15.5px] font-semibold text-fg truncate">
              {pick('配置 Key 可用模型与能力', 'Configure Key Models & Capabilities')} · {title}
            </h2>
            <p className="text-[12px] text-fg-secondary mt-0.5 truncate">
              {pick(
                '探测可用模型，默认跟随精准官方规格（也可自定义上下文、推理档位与多模态输入）',
                'Probe live models with accurate official specs by default, or override context, reasoning, and modalities',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="btn-ghost !h-8 !w-8 !p-0 shrink-0"
            aria-label={pick('关闭', 'Close')}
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
            <span>{probing ? pick('探测中...', 'Probing...') : pick('探测可用模型', 'Probe Models')}</span>
          </button>

          <label className="inline-flex items-center gap-1.5 text-[12px] text-fg-secondary cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={includeNonChat}
              onChange={(e) => setIncludeNonChat(e.target.checked)}
            />
            <span>{pick('含生图/向量', 'Include image/embed')}</span>
          </label>

          <form onSubmit={handleManualAdd} className="flex items-center gap-1.5 ml-auto">
            <input
              value={manualModel}
              onChange={(e) => setManualModel(e.target.value)}
              placeholder={pick('手动输入模型 ID，如 gpt-6.2-sol', 'Add model ID, e.g. gpt-6.2-sol')}
              className="input-field !h-8 !w-56 font-mono text-[12px]"
            />
            <button type="submit" className="btn-secondary !h-8 text-[12.5px]">
              <Plus size={13} />
              <span>{pick('添加', 'Add')}</span>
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
                  <span className="num">
                    {pick(
                      `探测到 ${probedModels.length} 个可用模型（点击勾选加入下方配置）`,
                      `Probed ${probedModels.length} available models (click to add below)`,
                    )}
                  </span>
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
                      placeholder={pick('筛选模型...', 'Filter models...')}
                      className="input-field !h-7 !pl-7 !w-44 text-[12px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddFlagshipBatch}
                    className="btn-secondary !h-7 text-[12px]"
                  >
                    {pick('一键加入主力', 'Add Flagships')}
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
            <div className="py-12 text-center text-[13px] text-fg-tertiary">
              {pick('正在加载模型配置...', 'Loading model catalog...')}
            </div>
          ) : entries.length === 0 ? (
            <div
              className="py-10 px-6 rounded-[10px] text-center"
              style={{ background: 'var(--bg-1)', border: '1px dashed var(--border-default)' }}
            >
              <div className="text-[13.5px] font-medium text-fg">
                {pick('尚未配置自定义模型目录', 'No custom model catalog configured')}
              </div>
              <p className="text-[12px] text-fg-secondary mt-1">
                {pick(
                  '点击左上角「探测可用模型」一键拉取当前 Key 可用模型，或手动输入模型 ID；留空则使用客户端默认模型。',
                  'Click "Probe Models" to fetch live models for this key, or enter a model ID manually.',
                )}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {entries.map((entry) => {
                const followOfficial = entry.followOfficialDefaults ?? true
                const officialSpec = inferOfficialSpecLocal(entry.model)
                return (
                  <div
                    key={entry.model}
                    className="rounded-[10px] p-4 flex flex-col gap-3"
                    style={{
                      background: 'var(--bg-2)',
                      border: `1px solid ${entry.isDefault ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                    }}
                  >
                    {/* Row 1: Model ID + Default + Follow Official Toggle + Display name + Remove */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setDefaultModel(entry.model)}
                          title={pick('设为默认模型', 'Set as default model')}
                          className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] text-[12px] font-medium cursor-pointer transition-colors"
                          style={{
                            background: entry.isDefault ? 'var(--accent-soft)' : 'var(--bg-3)',
                            color: entry.isDefault ? 'var(--accent-text)' : 'var(--text-tertiary)',
                          }}
                        >
                          <Star size={12} fill={entry.isDefault ? 'currentColor' : 'none'} />
                          <span>{entry.isDefault ? pick('默认', 'Default') : pick('设默认', 'Set Default')}</span>
                        </button>
                        <span className="font-mono text-[13.5px] font-semibold text-fg truncate">
                          {entry.model}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {/* Dedicated 1-click Persistent Mode (持续模式 ∞) switch on every model row */}
                        <button
                          type="button"
                          onClick={() => toggleReasoningLevel(entry, 'persistent')}
                          title={pick(
                            '开启后 Codex 桌面端将对该模型解锁「持续模式 ∞ (Persistent)」',
                            'Unlocks Persistent Mode (∞) for this model in Codex Desktop',
                          )}
                          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer transition-colors shrink-0"
                          style={{
                            background: entry.reasoningLevels.includes('persistent')
                              ? 'var(--select-bg)'
                              : 'var(--bg-3)',
                            border: `1px solid ${
                              entry.reasoningLevels.includes('persistent')
                                ? 'var(--accent-border)'
                                : 'var(--border-subtle)'
                            }`,
                            color: entry.reasoningLevels.includes('persistent')
                              ? 'var(--accent-text)'
                              : 'var(--text-tertiary)',
                          }}
                        >
                          <span>{pick('持续 ∞', 'Persistent ∞')}</span>
                          <span className="font-mono text-[11px]">
                            {entry.reasoningLevels.includes('persistent')
                              ? pick('开', 'ON')
                              : pick('关', 'OFF')}
                          </span>
                        </button>
                        <label
                          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer select-none"
                          style={{
                            background: followOfficial ? 'var(--success-soft)' : 'var(--bg-3)',
                            color: followOfficial ? 'var(--success-text)' : 'var(--text-secondary)',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={followOfficial}
                            onChange={(e) =>
                              updateEntry(entry.model, { followOfficialDefaults: e.target.checked })
                            }
                            className="accent-[var(--brand)]"
                          />
                          <ShieldCheck size={12} />
                          <span>{pick('跟随官方配置', 'Follow Official')}</span>
                        </label>
                        <input
                          value={entry.displayName || ''}
                          onChange={(e) =>
                            updateEntry(entry.model, { displayName: e.target.value || null })
                          }
                          placeholder={pick('显示别名（可选）', 'Alias (optional)')}
                          className="input-field !h-7 !w-36 text-[12px]"
                        />
                        <button
                          type="button"
                          onClick={() => removeEntry(entry.model)}
                          className="btn-ghost !h-7 !w-7 !p-0 text-fg-tertiary hover:text-[var(--danger-text)]"
                          title={pick('移除模型', 'Remove model')}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {/* Row 2: Official Spec Summary OR Full Custom Capability Controls */}
                    {followOfficial ? (
                      <div
                        className="pt-2.5 flex items-center justify-between gap-3 text-[12px]"
                        style={{ borderTop: '1px solid var(--border-subtle)' }}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-secondary font-mono num min-w-0">
                          <span
                            className="badge-pill"
                            style={{ background: 'var(--bg-3)', color: 'var(--text-primary)' }}
                          >
                            {officialSpec.family}
                          </span>
                          <span>
                            {pick('上下文', 'Ctx')}: {formatCtx(entry.contextWindow)}
                          </span>
                          <span>·</span>
                          <span>
                            {pick('推理', 'Reasoning')}: {entry.reasoningLevels.join('/')} ({entry.defaultReasoningLevel})
                          </span>
                          <span>·</span>
                          <span>
                            {[
                              pick('文本', 'Text'),
                              entry.imageInput ? pick('图片', 'Image') : null,
                              entry.audioInput ? pick('音频', 'Audio') : null,
                            ]
                              .filter(Boolean)
                              .join(' + ')}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            updateEntry(entry.model, { followOfficialDefaults: false })
                          }
                          className="btn-ghost !h-6 !px-2 text-[11.5px] shrink-0"
                        >
                          {pick('自定义覆盖', 'Customize')}
                        </button>
                      </div>
                    ) : (
                      <div
                        className="pt-3 grid grid-cols-1 md:grid-cols-12 gap-3.5"
                        style={{ borderTop: '1px solid var(--border-subtle)' }}
                      >
                        {/* Context Window (4 cols) */}
                        <div className="md:col-span-4 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[11.5px] text-fg-secondary">
                            <span>{pick('上下文窗口', 'Context Window')}</span>
                            <span className="font-mono text-fg-tertiary num">
                              {formatCtx(entry.contextWindow)}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {CONTEXT_PRESETS.map((p) => {
                              const active = entry.contextWindow === p.value
                              return (
                                <button
                                  key={p.label}
                                  type="button"
                                  onClick={() =>
                                    updateEntry(entry.model, {
                                      followOfficialDefaults: false,
                                      contextWindow: p.value,
                                    })
                                  }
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
                                updateEntry(entry.model, {
                                  followOfficialDefaults: false,
                                  contextWindow: Math.round(v),
                                })
                              }
                            }}
                            className="input-field !h-7 font-mono text-[12px] num"
                          />
                        </div>

                        {/* Reasoning Depth (5 cols) */}
                        <div className="md:col-span-5 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[11.5px] text-fg-secondary">
                            <span>{pick('推理深度档位', 'Reasoning Depth')}</span>
                            <label className="inline-flex items-center gap-1.5">
                              <span className="text-fg-tertiary">{pick('默认', 'Default')}</span>
                              <select
                                value={entry.defaultReasoningLevel}
                                onChange={(e) =>
                                  updateEntry(entry.model, {
                                    followOfficialDefaults: false,
                                    defaultReasoningLevel: e.target.value,
                                  })
                                }
                                className="rounded-[5px] px-1.5 h-5 text-[11px] font-mono outline-none"
                                style={{
                                  background: 'var(--bg-3)',
                                  border: '1px solid var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }}
                              >
                                {entry.reasoningLevels.map((lvl) => {
                                  const opt = REASONING_LEVEL_OPTIONS.find((o) => o.id === lvl)
                                  return (
                                    <option key={lvl} value={lvl}>
                                      {(locale === 'en' ? opt?.en : opt?.zh) || lvl} ({lvl})
                                    </option>
                                  )
                                })}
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
                                  {locale === 'en' ? opt.en : opt.zh}
                                </button>
                              )
                            })}
                          </div>
                        </div>

                        {/* Input Modalities: Image & Audio (3 cols) */}
                        <div className="md:col-span-3 flex flex-col gap-1.5">
                          <span className="text-[11.5px] text-fg-secondary">
                            {pick('多模态输入', 'Modalities')}
                          </span>
                          <div className="flex flex-col gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateEntry(entry.model, {
                                  followOfficialDefaults: false,
                                  imageInput: !entry.imageInput,
                                })
                              }
                              className="h-7 px-2.5 rounded-[7px] text-[12px] flex items-center justify-between cursor-pointer transition-colors"
                              style={{
                                background: entry.imageInput ? 'var(--select-bg)' : 'var(--bg-3)',
                                border: `1px solid ${entry.imageInput ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                                color: entry.imageInput ? 'var(--accent-text)' : 'var(--text-secondary)',
                              }}
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <ImageIcon size={12} />
                                <span>{pick('图片输入', 'Image')}</span>
                              </span>
                              <span className="text-[11px]">
                                {entry.imageInput ? pick('开启', 'On') : pick('关闭', 'Off')}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateEntry(entry.model, {
                                  followOfficialDefaults: false,
                                  audioInput: !entry.audioInput,
                                })
                              }
                              className="h-7 px-2.5 rounded-[7px] text-[12px] flex items-center justify-between cursor-pointer transition-colors"
                              style={{
                                background: entry.audioInput ? 'var(--select-bg)' : 'var(--bg-3)',
                                border: `1px solid ${entry.audioInput ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                                color: entry.audioInput ? 'var(--accent-text)' : 'var(--text-secondary)',
                              }}
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <Mic size={12} />
                                <span>{pick('音频输入', 'Audio')}</span>
                              </span>
                              <span className="text-[11px]">
                                {entry.audioInput ? pick('开启', 'On') : pick('关闭', 'Off')}
                              </span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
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
              ? pick(
                  `已配置 ${entries.length} 个模型 · 默认 ${defaultEntry?.model}`,
                  `${entries.length} configured · Default ${defaultEntry?.model}`,
                )
              : pick(
                  '未限定模型（沿用工具内置默认模型列表）',
                  'Unrestricted (uses built-in agent defaults)',
                )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="btn-ghost !h-8 text-[12.5px]"
            >
              {pick('取消', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(false)}
              className="btn-secondary !h-8 text-[12.5px]"
            >
              {pick('仅保存', 'Save')}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(true)}
              className="btn-primary !h-8 text-[12.5px]"
            >
              {syncingCodex ? <Loader2 size={13} className="animate-spin" /> : null}
              <span>{pick('保存并同步到 Codex', 'Save & Sync to Codex')}</span>
            </button>
          </div>
        </div>
      </div>

      <CodexExternalGuardModal
        status={externalGuardStatus}
        busy={cleaningGuard}
        onCancel={() => setExternalGuardStatus(null)}
        onCleanResidualsOnly={async () => {
          setCleaningGuard(true)
          try {
            const res = await ipc.releaseCodexTakeover(true)
            onToast(res.summary, 'success')
            setExternalGuardStatus(null)
          } catch (err) {
            onToast(String(err), 'error')
          } finally {
            setCleaningGuard(false)
          }
        }}
        onConfirmTakeover={() => {
          setExternalGuardStatus(null)
          void handleSave(true, true)
        }}
      />
    </div>
  )
}
