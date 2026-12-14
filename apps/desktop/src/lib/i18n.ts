export type Locale = 'zh' | 'en'

const dict = {
  zh: {
    navWorkspace: '工作台',
    navAgents: 'Agent 中心',
    navRouter: '路由与代理',
    navPlaza: '广场与资产',
    navSessions: '对话档案',
    navAccount: '66code 账户',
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
    navWorkspace: 'Workspace',
    navAgents: 'Agents',
    navRouter: 'Router',
    navPlaza: 'Plaza & Assets',
    navSessions: 'Sessions',
    navAccount: '66code Account',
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
