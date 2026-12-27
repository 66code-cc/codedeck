import React, { createContext, useContext } from 'react'

export type Locale = 'zh' | 'en'

const dict = {
  zh: {
    navQuickStart: '快速开始',
    navWorkspace: '调度工作台',
    navAgents: '工具与下载',
    navRouter: '路由与用量',
    navPlaza: '广场与 MCP',
    navSessions: '对话档案',
    navAccount: '账号与密钥',
    navSettings: '系统设置',
    collapseSidebar: '收起侧栏',
    expandSidebar: '展开侧栏',
    quickCommand: '快捷命令',
    notLoggedIn: '未登录 66code',
    signInNow: '立即登录',
    balance: '余额',
    proxyActive: '本地代理运行中',
    proxyGlobal: '全局接管中',
    themeDark: '深色石墨',
    themeLight: '浅色暖纸',
  },
  en: {
    navQuickStart: 'Quick Start',
    navWorkspace: 'Workspace',
    navAgents: 'Agents & Apps',
    navRouter: 'Router & Usage',
    navPlaza: 'Plaza & MCP',
    navSessions: 'Sessions',
    navAccount: 'Account & Keys',
    navSettings: 'Settings',
    collapseSidebar: 'Collapse',
    expandSidebar: 'Expand',
    quickCommand: 'Command',
    notLoggedIn: 'Not signed in',
    signInNow: 'Sign in',
    balance: 'Balance',
    proxyActive: 'Proxy Active',
    proxyGlobal: 'Global Proxy',
    themeDark: 'Graphite',
    themeLight: 'Warm Paper',
  },
} as const

export type I18nKey = keyof typeof dict.zh

export function t(locale: Locale, key: I18nKey): string {
  return dict[locale][key]
}

export interface I18nContextValue {
  locale: Locale
  pick: (zh: string, en: string) => string
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'zh',
  pick: (zh) => zh,
})

export const I18nProvider: React.FC<{ locale: Locale; children: React.ReactNode }> = ({
  locale,
  children,
}) => {
  const value: I18nContextValue = {
    locale,
    pick: (zh, en) => (locale === 'en' ? en : zh),
  }
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
