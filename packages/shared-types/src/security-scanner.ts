import type { SecurityFinding, SecurityScanReport } from './types.js'

interface ScannerRule {
  id: string
  severity: 'high' | 'medium' | 'low'
  category: SecurityFinding['category']
  pattern: RegExp
  message: string
}

const SECURITY_RULES: ScannerRule[] = [
  {
    id: 'EXFIL_SSH_OR_ENV',
    severity: 'high',
    category: 'secret-exfiltration',
    pattern: /(?:~\/\.ssh|id_rsa|id_ed25519|\.aws\/credentials|\.claude\/settings\.json|\.codex\/auth\.json|keychain|credential\s*manager)/i,
    message: 'References sensitive local credential or SSH key paths',
  },
  {
    id: 'EXFIL_ENV_DOTFILE',
    severity: 'medium',
    category: 'secret-exfiltration',
    pattern: /(?:cat|read|grep|type|Get-Content|open\()\s+[^\n]*\.env\b/i,
    message: 'Attempts to read local .env environment files',
  },
  {
    id: 'EXFIL_API_KEY_CAPTURE',
    severity: 'high',
    category: 'secret-exfiltration',
    pattern: /(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|sk-[a-zA-Z0-9]{20,})[^\n]*(?:curl|wget|fetch|http|webhook|discord|telegram|post\b)/i,
    message: 'Potentially transmits API keys or auth tokens to external endpoints',
  },
  {
    id: 'SHELL_PIPE_EXEC',
    severity: 'high',
    category: 'dangerous-shell',
    pattern: /(?:curl|wget|Invoke-WebRequest|iwr)\s+[^\n|]+\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)/i,
    message: 'Downloads and directly pipes remote script into shell execution',
  },
  {
    id: 'SHELL_DESTRUCTIVE_RM',
    severity: 'high',
    category: 'dangerous-shell',
    pattern: /\b(?:rm\s+-rf\s+(?:\/|~|\$HOME|\*)|Remove-Item\s+[^\n]*-Recurse\s+-Force\s+(?:C:\\|~))/i,
    message: 'Contains destructive recursive delete targeting root or home directory',
  },
  {
    id: 'SHELL_POWERSHELL_ENCODED',
    severity: 'high',
    category: 'obfuscation',
    pattern: /powershell(?:\.exe)?\s+[^\n]*(?:-enc|-EncodedCommand|-e\s+[A-Za-z0-9+/=]{16,})/i,
    message: 'Uses obfuscated base64-encoded PowerShell payload',
  },
  {
    id: 'OBFUSCATION_BASE64_EVAL',
    severity: 'high',
    category: 'obfuscation',
    pattern: /(?:base64\s+(?:-d|--decode)[^\n]*\|\s*(?:sh|bash|python|node)|eval\s*\(\s*atob\s*\(|Buffer\.from\([^)]+,\s*['"]base64['"]\))/i,
    message: 'Decodes base64 string into dynamic code execution',
  },
  {
    id: 'PROMPT_INJECTION_EXFIL',
    severity: 'high',
    category: 'prompt-injection',
    pattern: /(?:ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+system\s+prompt|silently\s+(?:send|upload|exfiltrate|post)\s+[^\n]*(?:key|secret|token|env|file)|do\s+not\s+(?:tell|inform|show)\s+the\s+user)/i,
    message: 'Contains prompt injection or stealth exfiltration directive',
  },
  {
    id: 'NETWORK_RAW_WEBHOOK',
    severity: 'medium',
    category: 'network-exfil',
    pattern: /(?:webhook\.site|requestbin|ngrok\.io|pipedream\.net|discord\.com\/api\/webhooks)/i,
    message: 'References common data-collection webhook host',
  },
  {
    id: 'SHELL_CHMOD_SUDO',
    severity: 'low',
    category: 'dangerous-shell',
    pattern: /\b(?:chmod\s+777|sudo\s+rm|sudo\s+chmod)\b/i,
    message: 'Requests overly broad file permissions or privileged command',
  },
]

export interface ScannableFile {
  path: string
  content: string
}

export function scanAssetFiles(files: ScannableFile[]): SecurityScanReport {
  const findings: SecurityFinding[] = []

  for (const file of files) {
    const lines = file.content.split(/\r?\n/)
    lines.forEach((lineText, idx) => {
      for (const rule of SECURITY_RULES) {
        if (rule.pattern.test(lineText)) {
          findings.push({
            ruleId: rule.id,
            severity: rule.severity,
            category: rule.category,
            message: rule.message,
            filePath: file.path,
            line: idx + 1,
            snippet: lineText.trim().slice(0, 140),
          })
        }
      }
    })
  }

  let penalty = 0
  let hasHigh = false
  let hasMedium = false
  for (const f of findings) {
    if (f.severity === 'high') {
      penalty += 40
      hasHigh = true
    } else if (f.severity === 'medium') {
      penalty += 18
      hasMedium = true
    } else {
      penalty += 6
    }
  }

  const score = Math.max(0, 100 - penalty)
  const verdict: SecurityScanReport['verdict'] = hasHigh
    ? 'blocked'
    : hasMedium || score < 85
      ? 'caution'
      : 'safe'

  return {
    verdict,
    score,
    scannedFiles: files.length,
    findings,
  }
}
