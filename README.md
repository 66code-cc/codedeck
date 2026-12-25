# CodeDeck by 66code (`v0.1.4` Preview)

> Open-source, lightweight **Tauri 2** desktop control tower for AI Coding Agents — unifying a 3-step novice Quick Start wizard, 1-click official agent & runtime downloads, cross-protocol local routing proxy with real token analytics, visual JSON + Codex TOML MCP management, multi-worktree split terminals with Diff comments & commit, local cross-agent session archive (`--resume`), encrypted config bundle migration, and native 66code account integration.

**MIT Licensed · Local-First · BYOK Friendly · Zero Built-in Proxy/VPN Tunneling**

---

## Core Capabilities

- **Zero-Barrier 3-Step Quick Start (`快速开始`)**
  - Designed for first-time users: Step 1 connect 66code or any API key → Step 2 1-click install missing runtimes (`Node.js`/`Git`/`Python`/`uv`) and official agents → Step 3 1-click configure all installed tools and start coding.
- **19+ Agent Adapters + Verified 1-Click Official Downloads**
  - **Tier 1 CLI (Full Lifecycle)**: Claude Code, Codex CLI, Gemini CLI, OpenCode, Kimi Code (`code.kimi.com`), ZCode CLI (`zai-org/ZCode`), DeepSeek Harness (`dsh`), MiniMax Code (`mcode`), Cursor CLI, Aider, Goose (`aaif-goose/goose`), Hermes, Grok CLI.
  - **Tier 2 GUI & Extensions**: WorkBuddy, MiniMax Design / Element, ZCode Desktop, Cursor IDE (direct Windows installer + `winget`), Windsurf (`winget`/`brew`), Cline / Roo Code (`code --install-extension`).
  - Live binary download progress bars, GitHub Releases auto-resolution, China `npmmirror` acceleration option, and mandatory pre-write **Config Time Machine** snapshots & 1-click rollback.
- **CC Switch Full-Parity Local Proxy (`127.0.0.1`) & Migration**
  - **Cross-Protocol Bridge**: Automatic Anthropic Messages ↔ OpenAI Chat Completions translation (both non-stream & SSE streaming with `tool_use`/`tool_calls` and `usage`).
  - **Real Token & Cost Analytics**: Zero-buffer SSE stream usage parser backed by SQLite + live 66code model pricing cache, 14-day spend & model distribution charts, and Daily/Session Budget Circuit Breaker.
  - **Custom Routing Rules CRUD**: Visual rule editor + 1-click presets (`省钱/满血`), Intent Tier-Saving Router, `count_tokens` local estimation fallback, and health-aware Failover.
  - **Encrypted Config Bundle Migration**: Export/Import providers, routing rules, and MCP configs as a single file (AES-256-GCM + PBKDF2-HMAC-SHA256 passphrase encryption whenever secrets are included).
  - **Built-in SemVer Auto-Updater**: Checks GitHub Releases, downloads OS installers with progress, and launches upgrade in-app.
- **Embedded Multi-Terminal & Git Worktree Workspace (Orca-grade)**
  - Native Rust `portable-pty` + `xterm.js` multi-tab & **2-pane split view** terminals with per-profile isolated config directories (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`).
  - Automatic `git worktree` isolation + `.env`/`.env.local` auto-copy hook + real-time Git Diff drawer with **inline review comments sent straight to the active agent** and **1-click Stage & Commit** + OS native desktop notifications.
- **Live Dynamic Plaza (100,000+ Skills · 5,000+ MCPs · 1,200+ Roles · 1,400+ Rules) + Visual JSON & Codex TOML MCP Manager**
  - Powered by Hono + SQLite/D1 (`https://api.66code.cc/api/v1/plaza/*`) aggregating `skills.sh`, official Anthropic/OpenAI/Vercel/HuggingFace skill repos, Official MCP Registry + Awesome-MCP lists, Chinese & English role cards, and Cursor/MDC rules, with cloud favorites, likes, comments/reviews, and community submissions.
  - Visual MCP CRUD panel supporting stdio/HTTP/SSE, live `initialize` + `tools/list` connectivity probes, enable/disable switches, and unified sync to **both JSON (`mcp.json`, `~/.claude.json`) and Codex TOML (`~/.codex/config.toml`)**.
  - Cross-agent Rules/Skills/Roles sync (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules`) gated by mandatory local **Static Security Scanner**.
- **Local Cross-Agent Session Vault (SQLite FTS5)**
  - Automatically archives local transcripts every 5 minutes across Claude Code (defeating 30-day pruning), Codex, Gemini CLI, OpenCode, Kimi Code, and ZCode.
  - Millisecond FTS5 full-text search, token/cost breakdown, Markdown/HTML export, **1-click native Resume** (`claude --resume`, `codex resume`, `opencode -s`, `kimi --resume`), and **Cross-Agent Handoff**.
- **66code First-Class Integration + BYOK**
  - Works with any OpenAI/Anthropic/Gemini-compatible API key or official CLI subscription profile.
  - First-class 66code support: Desktop OAuth + Email/2FA login, balance & recharge (Alipay EasyPay / USDT / Redeem codes), API Key management, live model pricing & channel health probes, and built-in 8-question Pure-Blood / Downgrade Check.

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
