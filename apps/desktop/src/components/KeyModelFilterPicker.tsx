import React, { useMemo, useState } from 'react'
import {
  Building2,
  Check,
  Code2,
  Palette,
  Plus,
  Search,
  Sparkles,
  Sun,
  Terminal,
  X,
} from 'lucide-react'
import type { PricingModel } from '@codedeck/shared/types'
import { useI18n } from '@/lib/i18n'
import {
  KEY_SCENARIO_PRESETS,
  MODALITIES,
  PICKER_TIERS,
  VENDOR_LABELS,
  inferModelModality,
  inferModelTier,
  inferModelVendor,
  matchPresetModels,
  type KeyScenarioPreset,
  type ModalityFilter,
  type PickerTierFilter,
  type ScenarioPresetId,
  type VendorId,
} from '@/lib/keyModelFilters'

interface KeyModelFilterPickerProps {
  catalog: PricingModel[]
  selectedModels: string[]
  onChangeSelected: (next: string[]) => void
}

function PresetIcon({ id }: { id: ScenarioPresetId }) {
  if (id === 'enterprise') return <Building2 size={12} />
  if (id === 'coding') return <Code2 size={12} />
  if (id === 'ops') return <Terminal size={12} />
  if (id === 'design') return <Palette size={12} />
  if (id === 'daily') return <Sun size={12} />
  return <Sparkles size={12} />
}

export const KeyModelFilterPicker: React.FC<KeyModelFilterPickerProps> = ({
  catalog,
  selectedModels,
  onChangeSelected,
}) => {
  const { locale, pick } = useI18n()
  const [search, setSearch] = useState('')
  const [modality, setModality] = useState<ModalityFilter>('all')
  const [tier, setTier] = useState<PickerTierFilter>('all')
  const [vendor, setVendor] = useState<VendorId | 'all'>('all')
  const [activePresetId, setActivePresetId] = useState<ScenarioPresetId | null>(null)

  const selectedSet = useMemo(() => new Set(selectedModels), [selectedModels])

  const presetMatches = useMemo(() => {
    const map = new Map<ScenarioPresetId, string[]>()
    for (const preset of KEY_SCENARIO_PRESETS) {
      map.set(preset.id, matchPresetModels(preset, catalog))
    }
    return map
  }, [catalog])

  const annotated = useMemo(
    () =>
      catalog.map((row) => ({
        row,
        modality: inferModelModality(row),
        tier: inferModelTier(row),
        vendor: inferModelVendor(row.model, row.platform),
      })),
    [catalog],
  )

  const modalityCounts = useMemo(() => {
    const counts: Record<ModalityFilter, number> = {
      all: annotated.length,
      token: 0,
      image: 0,
      video: 0,
      audio: 0,
      per_request: 0,
    }
    for (const item of annotated) counts[item.modality] += 1
    return counts
  }, [annotated])

  const tierCounts = useMemo(() => {
    const counts: Record<PickerTierFilter, number> = {
      all: annotated.length,
      default: 0,
      lite: 0,
      enterprise: 0,
      limited: 0,
      unlimited: 0,
    }
    for (const item of annotated) counts[item.tier] += 1
    return counts
  }, [annotated])

  const vendorFacets = useMemo(() => {
    const map = new Map<VendorId, number>()
    for (const item of annotated) {
      map.set(item.vendor, (map.get(item.vendor) || 0) + 1)
    }
    return Array.from(map.entries())
      .map(([id, count]) => ({ id, count, ...VENDOR_LABELS[id] }))
      .sort((a, b) => b.count - a.count)
  }, [annotated])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return annotated.filter((item) => {
      if (modality !== 'all' && item.modality !== modality) return false
      if (tier !== 'all' && item.tier !== tier) return false
      if (vendor !== 'all' && item.vendor !== vendor) return false
      if (q) {
        const vLbl = `${VENDOR_LABELS[item.vendor].zh} ${VENDOR_LABELS[item.vendor].en}`.toLowerCase()
        if (
          !item.row.model.toLowerCase().includes(q) &&
          !(item.row.platform || '').toLowerCase().includes(q) &&
          !vLbl.includes(q)
        ) {
          return false
        }
      }
      return true
    })
  }, [annotated, modality, tier, vendor, search])

  const applyPreset = (preset: KeyScenarioPreset, merge: boolean) => {
    const ids = presetMatches.get(preset.id) || []
    if (ids.length === 0) return
    if (merge) {
      const merged = Array.from(new Set([...selectedModels, ...ids]))
      onChangeSelected(merged)
    } else {
      setActivePresetId(preset.id)
      onChangeSelected(ids)
    }
  }

  const toggleModel = (modelId: string) => {
    setActivePresetId(null)
    if (selectedSet.has(modelId)) {
      onChangeSelected(selectedModels.filter((m) => m !== modelId))
    } else {
      onChangeSelected([...selectedModels, modelId])
    }
  }

  const selectAllFiltered = () => {
    setActivePresetId(null)
    const ids = filtered.map((f) => f.row.model)
    onChangeSelected(Array.from(new Set([...selectedModels, ...ids])))
  }

  const deselectFiltered = () => {
    setActivePresetId(null)
    const removeSet = new Set(filtered.map((f) => f.row.model))
    onChangeSelected(selectedModels.filter((m) => !removeSet.has(m)))
  }

  const modalityLabel = (m: ModalityFilter) => {
    switch (m) {
      case 'all':
        return pick('全部', 'All')
      case 'token':
        return pick('文本', 'Text')
      case 'image':
        return pick('生图', 'Image')
      case 'video':
        return pick('视频', 'Video')
      case 'audio':
        return pick('音频', 'Audio')
      case 'per_request':
        return pick('按次', 'Per Call')
    }
  }

  const tierLabel = (t: PickerTierFilter) => {
    switch (t) {
      case 'all':
        return pick('全部', 'All')
      case 'default':
        return pick('默认', 'Default')
      case 'lite':
        return pick('轻享', 'Lite')
      case 'enterprise':
        return pick('企业', 'Enterprise')
      case 'limited':
        return pick('限时', 'Limited')
      case 'unlimited':
        return pick('无限', 'Unlimited')
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {/* 1. Scenario Presets (6 compact cards aligned with 66code web console) */}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-semibold text-fg-tertiary uppercase tracking-wide">
          {pick('场景预设（点击替换，点 + 叠加）', 'Scenario Presets (click to replace, + to merge)')}
        </span>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
          {KEY_SCENARIO_PRESETS.map((preset) => {
            const count = presetMatches.get(preset.id)?.length ?? 0
            const active = activePresetId === preset.id
            return (
              <div
                key={preset.id}
                className="group relative flex flex-col rounded-[8px] transition-colors"
                style={{
                  background: active ? 'var(--select-bg)' : 'var(--bg-2)',
                  border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                }}
              >
                <button
                  type="button"
                  disabled={count === 0}
                  onClick={() => applyPreset(preset, false)}
                  className="flex flex-col gap-0.5 px-2.5 py-1.5 text-left cursor-pointer disabled:opacity-40"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className="inline-flex items-center gap-1 text-[11.5px] font-semibold"
                      style={{ color: active ? 'var(--accent-text)' : 'var(--text-primary)' }}
                    >
                      <PresetIcon id={preset.id} />
                      <span>{locale === 'en' ? preset.labelEn : preset.labelZh}</span>
                    </span>
                    <span className="font-mono num text-[10px] text-fg-tertiary">{count}</span>
                  </div>
                  <span className="text-[10.5px] text-fg-tertiary truncate">
                    {locale === 'en' ? preset.hintEn : preset.hintZh}
                  </span>
                </button>
                {count > 0 && (
                  <button
                    type="button"
                    onClick={() => applyPreset(preset, true)}
                    title={pick(`叠加「${preset.labelZh}」模型`, `Merge ${preset.labelEn} preset`)}
                    className="absolute right-1 bottom-1 w-4 h-4 rounded-[4px] inline-grid place-items-center cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity"
                    style={{ background: 'var(--bg-4)', color: 'var(--text-secondary)' }}
                  >
                    <Plus size={10} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* 2. 4-Way Filter Controls: Search + Type + Tier + Vendor */}
      <div
        className="rounded-[10px] p-3 flex flex-col gap-2.5"
        style={{ background: 'var(--bg-2)', border: '1px solid var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search
              size={12}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-tertiary pointer-events-none"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={pick('搜索模型 ID 或厂牌…', 'Search model ID or vendor…')}
              className="input-field !h-8 !pl-7 text-[12px]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] font-medium text-fg-tertiary mr-0.5">
              {pick('类型', 'Type')}
            </span>
            {MODALITIES.filter((m) => m === 'all' || modalityCounts[m] > 0 || modality === m).map(
              (m) => {
                const active = modality === m
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModality(m)}
                    className="inline-flex items-center gap-1 h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer transition-colors"
                    style={{
                      background: active ? 'var(--select-bg)' : 'var(--bg-3)',
                      color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                      border: `1px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                    }}
                  >
                    <span>{modalityLabel(m)}</span>
                    <span className="font-mono num text-[10px] opacity-75">{modalityCounts[m]}</span>
                  </button>
                )
              },
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] font-medium text-fg-tertiary mr-0.5">
              {pick('档位', 'Tier')}
            </span>
            {PICKER_TIERS.filter((t) => t === 'all' || tierCounts[t] > 0 || tier === t).map((t) => {
              const active = tier === t
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTier(t)}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--select-bg)' : 'var(--bg-3)',
                    color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                  }}
                >
                  <span>{tierLabel(t)}</span>
                  <span className="font-mono num text-[10px] opacity-75">{tierCounts[t]}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] font-medium text-fg-tertiary mr-0.5">
              {pick('厂牌', 'Vendor')}
            </span>
            <button
              type="button"
              onClick={() => setVendor('all')}
              className="inline-flex items-center gap-1 h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer"
              style={{
                background: vendor === 'all' ? 'var(--select-bg)' : 'var(--bg-3)',
                color: vendor === 'all' ? 'var(--accent-text)' : 'var(--text-secondary)',
                border: `1px solid ${vendor === 'all' ? 'var(--accent-border)' : 'transparent'}`,
              }}
            >
              {pick('全部', 'All')}
            </button>
            {vendorFacets.map((v) => {
              const active = vendor === v.id
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setVendor(active ? 'all' : v.id)}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--select-bg)' : 'var(--bg-3)',
                    color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                    border: `1px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                  }}
                >
                  <span>{locale === 'en' ? v.en : v.zh}</span>
                  <span className="font-mono num text-[10px] opacity-75">{v.count}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* 3. Batch actions + scrollable filtered model pills */}
      <div
        className="rounded-[10px] p-3 flex flex-col gap-2"
        style={{ background: 'var(--bg-1)', border: '1px solid var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <span className="text-fg-secondary num">
            {pick(
              `匹配 ${filtered.length} 个模型 · 已勾选 ${selectedModels.length} 个`,
              `${filtered.length} matched · ${selectedModels.length} selected`,
            )}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={selectAllFiltered}
              disabled={filtered.length === 0}
              className="btn-secondary !h-6 !px-2 text-[11px]"
            >
              {pick('全选当前', 'Select shown')}
            </button>
            <button
              type="button"
              onClick={deselectFiltered}
              disabled={filtered.length === 0}
              className="btn-ghost !h-6 !px-2 text-[11px]"
            >
              {pick('取消当前', 'Unselect shown')}
            </button>
            {selectedModels.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActivePresetId(null)
                  onChangeSelected([])
                }}
                className="btn-ghost !h-6 !px-2 text-[11px]"
                style={{ color: 'var(--danger-text)' }}
              >
                {pick('清空', 'Clear')}
              </button>
            )}
          </div>
        </div>

        <div className="max-h-48 overflow-y-auto flex flex-wrap gap-1.5 pt-0.5">
          {filtered.slice(0, 180).map(({ row }) => {
            const checked = selectedSet.has(row.model)
            return (
              <button
                key={row.model}
                type="button"
                onClick={() => toggleModel(row.model)}
                className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[7px] font-mono text-[11.5px] cursor-pointer transition-colors"
                style={{
                  background: checked ? 'var(--select-bg)' : 'var(--bg-2)',
                  border: `1px solid ${checked ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                  color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                {checked && <Check size={11} />}
                <span>{row.model}</span>
              </button>
            )
          })}
          {filtered.length === 0 && (
            <div className="w-full py-6 text-center text-[12px] text-fg-tertiary">
              {pick('当前筛选条件下没有匹配的模型', 'No models match the active filters')}
            </div>
          )}
        </div>

        {selectedModels.length > 0 && (
          <div
            className="pt-2 mt-1 flex flex-wrap items-center gap-1.5"
            style={{ borderTop: '1px solid var(--border-subtle)' }}
          >
            <span className="text-[11px] text-fg-tertiary mr-1">
              {pick('已选：', 'Selected:')}
            </span>
            {selectedModels.slice(0, 12).map((id) => (
              <span
                key={id}
                className="inline-flex items-center gap-1 px-2 h-6 rounded-[6px] font-mono text-[11px]"
                style={{
                  background: 'var(--accent-soft)',
                  color: 'var(--accent-text)',
                }}
              >
                <span>{id}</span>
                <button
                  type="button"
                  onClick={() => toggleModel(id)}
                  className="cursor-pointer opacity-75 hover:opacity-100"
                >
                  <X size={10} />
                </button>
              </span>
            ))}
            {selectedModels.length > 12 && (
              <span className="text-[11px] font-mono num text-fg-tertiary">
                +{selectedModels.length - 12}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
