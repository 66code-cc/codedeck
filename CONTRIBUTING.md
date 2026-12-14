# Contributing to CodeDeck

Thank you for helping grow CodeDeck!

## Adding a New Coding Agent (No Rust Code Required)

1. Add a JSON manifest to `registry/adapters/tier1-cli/<id>.json` or `registry/adapters/tier2-gui/<id>.json` following `registry/adapters/schema.json`.
2. Run `pnpm validate:adapters` to verify schema compliance and regenerate `registry/adapters/index.json`.
3. Open a Pull Request!

## Running Quality Checks

```bash
pnpm validate:adapters
pnpm typecheck
pnpm test
pnpm test:rust
```

## License

All contributions are licensed under the [MIT License](./LICENSE). Please do not copy code from copyleft (AGPL/GPL) or unlicensed repositories.
