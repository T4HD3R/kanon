# kanon

> Keep AI coding agents faithful to your existing design system.

Repo-aware design-system guardrails for `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party registries). Powered by Rust-backed parsers (`oxc-parser`, `lightningcss`, `fdir`) for millisecond scans.

## Quick Start

```bash
# Detect components.json / tsconfig paths, run initial health check, and scaffold .kanon/
npx kanon init --yes

# Inspect a single UI primitive or CSS token on demand
npx kanon inspect button
npx kanon inspect --primary

# Incremental check on Git-changed files (ideal for pre-commit and PRs)
npx kanon check --changed

# Sync DESIGN.md token tables from your CSS source of truth
npx kanon sync

# Emit SARIF 2.1.0 for GitHub Code Scanning
npx kanon check --sarif > kanon.sarif
```

See the full repository documentation at [github.com/T4HD3R/kanon](https://github.com/T4HD3R/kanon).
