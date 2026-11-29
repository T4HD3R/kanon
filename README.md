# Kanon

> Keep AI coding agents faithful to your existing design system.

Most AI UI skills only help you generate a one-off landing page. The moment an AI agent enters a real, long-lived codebase—with existing primitives, semantic tokens, and design docs—it drifts into **engineering-grade AI slop**:

- **Doc-to-code drift**: `DESIGN.md` says one token, `global.css` ships another.
- **Undefined tokens**: Components reference `var(--accent-text)` or `bg-(--ghost-surface)` that do not exist.
- **Shadow component systems**: 25 shadcn/Base UI primitives installed, yet the agent bypasses them with hand-rolled CSS classes (`.cf-panel`, `.cf-table`) and raw `<button>`/`<table>` markup.
- **Repeated arbitrary values**: `text-[11px]` copy-pasted 70 times instead of a semantic `@theme` token.

**Kanon** is a fast, repo-aware design-system guardrail for `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party registries). It auto-discovers `components.json` and `tsconfig.json` path aliases, follows multi-file CSS `@import` graphs in milliseconds via Rust-backed parsers (`oxc-parser`, `lightningcss`, `fdir`), and supports **watermark baseline freezing** so legacy repositories block new regressions immediately without stalling on historical debt.

## How Kanon Fits With `@shadcn/lint`

Kanon complements—rather than duplicates—single-file Tailwind linters such as `oxlint` + `@shadcn/lint`:

- **`@shadcn/lint` + `oxlint`**: Single-file class rules (`no-arbitrary-values`, `no-restyle`).
- **Kanon**: Repository-wide component inventory, multi-file CSS token source-of-truth & undefined-token checks, shadow-UI detection, watermark baseline freezing, `DESIGN.md` sync, and derived agent context.

## Severity Philosophy (Provable Errors Only)

| Tier           | Fails CI? | Default Rules                                                                 | Rationale                                                                                  |
| :------------- | :-------: | :---------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **`error`**    |    Yes    | `kanon/token-drift`, `kanon/undefined-token`                                  | 100% objective, provable mismatches                                                        |
| **`warn`**     |    No     | `kanon/shadow-ui`, `kanon/unused-primitive`, `kanon/repeated-arbitrary-value` | High-signal governance smells that may have intentional exceptions                         |
| **`advisory`** |    No     | `kanon/god-view`, `kanon/state-soup`                                          | Heuristic guidance for AI agents (`.kanon/.cache/context.md`) and reports; never blocks CI |

## CLI Usage (`npx kanon`)

```bash
# Detect components.json / tsconfig paths, run initial health check, and scaffold .kanon/
# Add --agents to inject Kanon's 6-line guardrail block into AGENTS.md
npx kanon init --yes --agents

# Fast Git-incremental check (staged, unstaged, untracked, or against a base ref)
npx kanon check --changed
npx kanon check --changed origin/main

# Inspect a single UI primitive (by name or export) or CSS token on demand
npx kanon inspect button
npx kanon inspect CardHeader
npx kanon inspect --primary

# Sync DESIGN.md token tables from CSS source of truth and refresh .kanon/.cache/
npx kanon sync
npx kanon sync --init-block

# Full repository health check (supports --json, --sarif, --html, --update-baseline)
npx kanon check --cwd apps/web
npx kanon check --cwd apps/web --update-baseline
npx kanon check --cwd apps/web --json
npx kanon check --cwd apps/web --sarif
npx kanon check --cwd apps/web --html .kanon/.cache/report.html

# Emit derived inventory.json and semantic-grouped agent context (.kanon/.cache/context.md)
npx kanon scan --cwd apps/web --write
```

### Inline Suppressions (Reason Required)

When an exception is intentional, suppress a single site with a mandatory `-- <reason>`:

```tsx
// kanon-ignore-next-line kanon/shadow-ui -- native submit button inside payment iframe
<button type="submit">Pay</button>
```

```css
/* kanon-ignore kanon/shadow-ui -- legacy print stylesheet card */
.print-card { ... }
```

## GitHub Actions (SARIF Inline PR Annotations)

Copy [docs/examples/kanon-ci.yml](docs/examples/kanon-ci.yml) into `.github/workflows/kanon.yml` to run `npx kanon check --sarif` and upload inline findings to GitHub Code Scanning.

## Agent Skill

Point your coding agent to [skills/kanon/SKILL.md](skills/kanon/SKILL.md) (also bundled inside the `kanon` npm package at `dist/skills/kanon/SKILL.md`) for the full closed-loop workflow (`scan --write` → `inspect` → `check --changed --json` → `sync`).

## Target Repository Footprint (`.kanon/`)

Kanon keeps the repository root clean with a single directory separating committed contracts from gitignored caches:

```text
<your-repo>/
└── .kanon/
    ├── config.json          # [committed] scan paths, rule severities, external token allowlist
    ├── baseline.json        # [committed] watermarked frozen legacy findings (optional)
    ├── specs/               # [committed, v0.2] per-view state & component specs
    ├── assets.json          # [committed, optional] asset manifest contract for @kanon/asset plugin
    └── .cache/              # [gitignored] derived inventory.json, context.md, HTML reports
```

## Roadmap

- **v0.1 (Current)**: Zero-config `components.json` & `tsconfig` discovery, recursive CSS `@import` graph, AST class/variant analysis (`cva`/`tv`/`cn`/`clsx`), watermark baselines, reasoned inline ignores, `init`, `scan`, `inspect`, `sync`, `check --changed`, SARIF 2.1.0, HTML reports, single-package `kanon` CLI.
- **v0.2 (Next)**: Data-driven view `spec` + multi-state Playwright Contact Sheet `verify` loop (agent drafts `reuseMap` + `stateMatrix`, human reviews, `verify` captures every declared state).
- **Separate plugin (`@kanon/asset`)**: Style-locked local/cloud image & motion asset pipeline (ComfyUI / Cloud adapters) decoupled from core via `.kanon/assets.json`.

## High-Performance Architecture

- **File discovery**: `tinyglobby` (`fdir`)
- **JS/TS/JSX/Astro AST**: `oxc-parser` (Rust NAPI)
- **CSS / Tailwind v4**: `lightningcss` (Rust NAPI)
- **Schemas**: `zod` v4
- **Build, QA & Release**: `pnpm`, `turbo`, `tsdown`, `oxlint`, `oxfmt`, `vitest`, `knip`, `lefthook`, `@changesets/cli`

## Local Development

```bash
pnpm install
pnpm check
pnpm build
pnpm pack:smoke
```

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request. All commits and PR titles must follow English-only Conventional Commits.

## License

[MIT](LICENSE)
