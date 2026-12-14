# CodeDeck by 66code

> Open-source, lightweight **Tauri 2** desktop control tower for AI Coding Agents — unifying multi-worktree embedded terminals, smart local routing proxy, 1-click official agent downloads & configuration, unified Skills/Roles/MCP/Rules asset governance, local cross-agent session archive, and native 66code account integration.

**MIT Licensed · Local-First · BYOK Friendly · Zero Built-in Proxy/VPN Tunneling**

---

## Core Capabilities

- **Embedded Multi-Terminal & Git Worktree Workspace (Orca-grade)**
  - Native Rust `portable-pty` + `xterm.js` multi-tab/split terminals with per-terminal process-scoped environment injection.
  - Automatic `git worktree` isolation per task + real-time Git Diff viewer + one-click external VS Code / terminal open + completion/approval notifications.
- **19+ Agent Adapters + 1-Click Official Installer**
  - **Tier 1 CLI (Full Lifecycle)**: Claude Code, Codex CLI, Gemini CLI, OpenCode, Kimi Code (`MoonshotAI/kimi-code`), ZCode CLI (`zai-org/ZCode`), DeepSeek Harness (`dsh`), MiniMax Code (`mcode`), Cursor CLI, Aider, Goose, Hermes, Grok CLI.
  - **Tier 2 GUI**: WorkBuddy, MiniMax Design / Desktop, ZCode Desktop, Cursor IDE, Windsurf, Cline / Roo Code.
  - Declarative JSON adapter manifests under `registry/adapters/` — community PRs welcome!
  - Mandatory pre-write **Config Time Machine** snapshots & 1-click rollback.
- **Smart Dual-Track Local Proxy (`127.0.0.1`)**
  - Embedded terminals route through `127.0.0.1` by default (zero global config pollution).
  - Global configs default to Direct write so your CLI keeps working after quitting; optional 1-click Global Proxy Takeover with guaranteed auto-restore on quit.
  - **Intent Tier-Saving Router** (main coding on flagship models, subagent/compaction auto-routed to 66code `-轻享` / budget models), `count_tokens` 404 local estimation fallback, human-readable 503/401 error translation, health-aware Failover, and Daily/Session Budget Circuit Breaker.
- **Dynamic Plaza + Unified Asset Sync + Pre-Install Security Gate**
  - Powered by **Cloudflare Workers + D1 + R2** (`services/plaza-worker`) with likes, ratings, comments, cloud favorites, community submissions, moderation queue, and automated open-source ecosystem seeding (`skills.sh`, `agency-agents`, `superpowers`, MCP Registry, plus official featured plugins like `mcp-openai-image`).
  - Cross-agent Rules/Skills/Roles/MCP synchronization (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules`, `mcp.json`).
  - Mandatory local **Static Security Scanner** before installing any third-party Skill or MCP.
- **Local Cross-Agent Session Vault (SQLite FTS5)**
  - Permanently archives local transcripts across Claude Code (defeating 30-day pruning), Codex, Gemini CLI, OpenCode, Kimi Code, and ZCode.
  - Millisecond FTS5 full-text search, token/cost breakdown, Markdown/HTML export, 1-click `--resume`, and **Cross-Agent Handoff** (package summary + changed files to continue seamlessly in another agent).
  - Conversation contents stay **100% local on disk** in V1 (schema & `SyncProvider` pre-built for future opt-in E2EE cloud sync).
- **66code First-Class Integration + BYOK**
  - Works with any OpenAI/Anthropic/Gemini-compatible API key or official CLI subscription profile.
  - First-class 66code support: Login/OAuth, balance & recharge (Alipay EasyPay / USDT / Redeem codes), API Key management, live 169-model pricing & channel health probes, and built-in 8-question Pure-Blood / Downgrade Check.

## Compliance & Privacy Notice

- CodeDeck contains **zero VPN, proxy tunnel, or network circumvention functionality**. All API connections use standard HTTPS respecting the user's own OS network environment.
- Service availability of 66code follows upstream supported regions; see `https://www.66code.cc/legal/supported-regions`.
- Local conversation transcripts are never uploaded without explicit opt-in.

## Development

```bash
pnpm install
pnpm validate:adapters
pnpm test
pnpm test:rust
pnpm tauri:dev
```

## License

[MIT](./LICENSE)
