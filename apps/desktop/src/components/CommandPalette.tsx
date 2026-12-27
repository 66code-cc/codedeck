import React, { useMemo, useState } from 'react'
import { Search, Sparkles, Terminal, Bot, Route, Store, Archive, Wallet, Sun, Moon, Settings } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import type { NavTab } from './Sidebar'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  onNavigate: (tab: NavTab) => void
  onToggleTheme: () => void
  theme: 'dark' | 'light'
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onNavigate,
  onToggleTheme,
  theme,
}) => {
  const { pick } = useI18n()
  const [query, setQuery] = useState('')

  const items = useMemo(
    () => [
      { id: 'qs', label: pick('打开 3 步快速开始向导', 'Open Quick Start'), icon: Sparkles, action: () => onNavigate('quickstart') },
      { id: 'ws', label: pick('打开多终端 Worktree 工作台', 'Open Multi-Agent Workspace'), icon: Terminal, action: () => onNavigate('workspace') },
      { id: 'ag', label: pick('打开工具与官方下载中心', 'Open Agents & Official Downloads'), icon: Bot, action: () => onNavigate('agents') },
      { id: 'rt', label: pick('打开用量统计与智能路由', 'Open Usage & Smart Routing'), icon: Route, action: () => onNavigate('router') },
      { id: 'pl', label: pick('打开技能广场与 MCP 管理', 'Open Skills Plaza & MCP'), icon: Store, action: () => onNavigate('plaza') },
      { id: 'ss', label: pick('检索跨 Agent 本地对话档案', 'Search Local Session Archive'), icon: Archive, action: () => onNavigate('sessions') },
      { id: 'ac', label: pick('账号、余额充值与 API Keys 管理', 'Account, Top-Up & API Keys'), icon: Wallet, action: () => onNavigate('account') },
      { id: 'st', label: pick('打开系统设置（更新、主题、自启与缓存）', 'Open Settings (Updates, Theme, Cache)'), icon: Settings, action: () => onNavigate('settings') },
      {
        id: 'th',
        label:
          theme === 'dark'
            ? pick('切换为浅色暖纸主题', 'Switch to Warm Paper Light Theme')
            : pick('切换为深色温润石墨主题', 'Switch to Dark Graphite Theme'),
        icon: theme === 'dark' ? Sun : Moon,
        action: onToggleTheme,
      },
    ],
    [onNavigate, onToggleTheme, theme, pick],
  )

  if (!open) return null

  const filtered = items.filter((i) => i.label.toLowerCase().includes(query.trim().toLowerCase()))

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div
          className="flex items-center gap-2.5 px-4 h-12"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <Search size={15} className="text-fg-tertiary" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={pick('输入命令或页面名称...', 'Type a command or page...')}
            className="w-full bg-transparent outline-none text-[13px] text-fg"
          />
          <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-surface-3 text-fg-tertiary">ESC</kbd>
        </div>
        <div className="p-2 flex flex-col gap-0.5 max-h-80 overflow-y-auto">
          {filtered.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.id}
                onClick={() => {
                  item.action()
                  onClose()
                  setQuery('')
                }}
                className="w-full flex items-center gap-2.5 px-3 h-10 rounded-[8px] text-[13px] text-fg-secondary hover:bg-surface-3 hover:text-fg cursor-pointer text-left transition-colors"
              >
                <Icon size={15} />
                <span>{item.label}</span>
              </button>
            )
          })}
          {filtered.length === 0 && (
            <div className="py-8 text-center text-[12px] text-fg-tertiary">
              {pick('未匹配到快捷命令', 'No matching commands')}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
