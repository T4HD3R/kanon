# kanon-ui

> Keep AI coding agents faithful to your existing design system.

Repo-aware design-system guardrails for `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party registries). Powered by Rust-backed parsers (`oxc-parser`, `lightningcss`, `fdir`) for millisecond scans.

## Quick Start

```bash
# Detect components.json / tsconfig paths, run initial health check, and scaffold .kanon/
npx kanon-ui init --yes

# Inspect a single UI primitive or CSS token on demand
npx kanon-ui inspect button
npx kanon-ui inspect --primary

# Incremental check on Git-changed files (ideal for pre-commit and PRs)
npx kanon-ui check --changed

# Sync DESIGN.md token tables from your CSS source of truth
npx kanon-ui sync

# Emit SARIF 2.1.0 for GitHub Code Scanning
npx kanon-ui check --sarif > kanon.sarif
```

Installing `kanon-ui` locally exposes both `kanon` and `kanon-ui` binaries (e.g. `pnpm kanon check`).

See the full repository documentation at [github.com/T4HD3R/kanon](https://github.com/T4HD3R/kanon).
