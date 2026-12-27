import React, { useMemo, useState } from 'react'
import { Search, Sparkles, Terminal, Bot, Route, Store, Archive, Wallet, Sun, Moon, Settings } from 'lucide-react'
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
  const [query, setQuery] = useState('')

  const items = useMemo(
    () => [
      { id: 'qs', label: '打开新手 3 步快速开始向导', icon: Sparkles, action: () => onNavigate('quickstart') },
      { id: 'ws', label: '打开多终端 Worktree 工作台（支持双栏分屏与 Diff 批注）', icon: Terminal, action: () => onNavigate('workspace') },
      { id: 'ag', label: '打开工具与下载中心（官方一键安装 / 防踩坑配置）', icon: Bot, action: () => onNavigate('agents') },
      { id: 'rt', label: '打开本地路由、跨协议桥接、真实 Token 账单与整包迁移', icon: Route, action: () => onNavigate('router') },
      { id: 'pl', label: '打开动态广场与可视化 MCP 管理（JSON + Codex TOML）', icon: Store, action: () => onNavigate('plaza') },
      { id: 'ss', label: '检索跨 Agent 本地对话档案（SQLite FTS5）', icon: Archive, action: () => onNavigate('sessions') },
      { id: 'ac', label: '66code 账户、余额充值、Key 管理与 8 题降智自测', icon: Wallet, action: () => onNavigate('account') },
      { id: 'st', label: '打开系统设置（应用内更新、主题配色、开机自启与缓存目录）', icon: Settings, action: () => onNavigate('settings') },
      {
        id: 'th',
        label: theme === 'dark' ? '切换为浅色暖纸主题' : '切换为深色温润石墨主题',
        icon: theme === 'dark' ? Sun : Moon,
        action: onToggleTheme,
      },
    ],
    [onNavigate, onToggleTheme, theme],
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
            placeholder="输入命令或页面名称..."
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
            <div className="py-8 text-center text-[12px] text-fg-tertiary">未匹配到快捷命令</div>
          )}
        </div>
      </div>
    </div>
  )
}
