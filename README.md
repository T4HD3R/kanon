# Kanon

> Keep AI coding agents faithful to your existing design system.

Most AI UI skills only help you generate a one-off landing page. The moment an AI agent enters a real, long-lived codebase—with existing primitives, semantic tokens, and design docs—it drifts into **engineering-grade AI slop**:

- **Doc-to-code drift**: `DESIGN.md` says one token, `global.css` ships another.
- **Undefined tokens**: Components reference `var(--accent-text)` or `bg-(--ghost-surface)` that do not exist.
- **Shadow component systems**: 25 shadcn/Base UI primitives installed, yet the agent bypasses them with hand-rolled CSS classes (`.cf-panel`, `.cf-table`) and raw `<button>`/`<table>` markup.
- **Repeated arbitrary values**: `text-[11px]` copy-pasted 70 times instead of a semantic `@theme` token.

**Kanon** is a fast, repo-aware design-system guardrail for `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party registries). It runs zero-config in milliseconds via Rust-backed parsers (`oxc-parser`, `lightningcss`, `fdir`) and supports **baseline freezing** so legacy repositories only block CI on new drift.

## How Kanon Fits With `@shadcn/lint`

Kanon complements—rather than duplicates—single-file Tailwind linters such as `oxlint` + `@shadcn/lint`:

- **`@shadcn/lint` + `oxlint`**: Single-file class rules (`no-arbitrary-values`, `no-restyle`).
- **Kanon**: Repository-wide component inventory, token source-of-truth & undefined-token checks, shadow-UI detection, baseline debt freezing, and derived agent context.

## Severity Philosophy (Provable Errors Only)

| Tier           | Fails CI? | Default Rules                                                                 | Rationale                                                                                  |
| :------------- | :-------: | :---------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **`error`**    |    Yes    | `kanon/token-drift`, `kanon/undefined-token`                                  | 100% objective, provable mismatches                                                        |
| **`warn`**     |    No     | `kanon/shadow-ui`, `kanon/unused-primitive`, `kanon/repeated-arbitrary-value` | High-signal governance smells that may have intentional exceptions                         |
| **`advisory`** |    No     | `kanon/god-view`, `kanon/state-soup`                                          | Heuristic guidance for AI agents (`.kanon/.cache/context.md`) and reports; never blocks CI |

## CLI Usage (v0.1)

```bash
# Zero-config read-only health check on any React/Astro + Tailwind v4 + shadcn repo
kanon check --cwd apps/web

# Freeze existing legacy findings so CI only blocks new drift
kanon check --cwd apps/web --update-baseline

# Machine-readable versioned JSON (schemaVersion: 1) with file:line, all locations, and structured fixes
kanon check --cwd apps/web --json

# Standard SARIF 2.1.0 for GitHub Code Scanning, IDEs, and CI pipelines
kanon check --cwd apps/web --sarif

# Generate a self-contained HTML report for team review or CI artifacts
kanon check --cwd apps/web --html .kanon/.cache/report.html

# Emit derived inventory.json and always-fresh agent context (.kanon/.cache/context.md)
kanon scan --cwd apps/web --write
```

## Target Repository Footprint (`.kanon/`)

Kanon keeps the repository root clean with a single directory separating committed contracts from gitignored caches:

```text
<your-repo>/
└── .kanon/
    ├── config.json          # [committed] scan paths, rule severities, external token allowlist
    ├── baseline.json        # [committed] frozen legacy findings (optional)
    ├── specs/               # [committed, v0.2] per-view state & component specs
    ├── assets.json          # [committed, optional] asset manifest contract for @kanon/asset plugin
    └── .cache/              # [gitignored] derived inventory.json, context.md, HTML reports
```

## Roadmap

- **v0.1 (Current)**: `init`, `scan`, `check`, `--update-baseline`, terminal & self-contained HTML reports, 3-tier severity, `oxc-parser` + `lightningcss` engine.
- **v0.2 (Planned)**: Data-driven view `spec` + multi-state Playwright Contact Sheet `verify` loop (agent drafts `reuseMap` + `stateMatrix`, human reviews, `verify` captures every declared state).
- **Separate plugin (`@kanon/asset`)**: Style-locked local/cloud image & motion asset pipeline (ComfyUI / Cloud adapters) decoupled from core via `.kanon/assets.json`.

## High-Performance Architecture

- **File discovery**: `tinyglobby` (`fdir`)
- **JS/TS/JSX/Astro AST**: `oxc-parser` (Rust NAPI)
- **CSS / Tailwind v4**: `lightningcss` (Rust NAPI)
- **Schemas**: `zod` v4
- **Build & QA**: `pnpm`, `turbo`, `tsdown`, `oxlint`, `oxfmt`, `vitest`, `knip`, `lefthook`

## Local Development

```bash
pnpm install
pnpm check
pnpm build
```

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request. All commits and PR titles must follow English-only Conventional Commits.

## License

[MIT](LICENSE)
