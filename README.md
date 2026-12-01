<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/kanon-logo-horizontal-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/kanon-logo-horizontal-color.svg" />
    <img alt="Kanon" src="docs/assets/kanon-logo-horizontal-color.svg" height="44" />
  </picture>
</p>

> Keep AI coding agents faithful to your existing design system.

Most AI UI skills only help you generate a one-off landing page. The moment an AI agent enters a real, long-lived codebase—with existing primitives, semantic tokens, and design docs—it drifts into **engineering-grade AI slop**:

- **Doc-to-code drift**: `DESIGN.md` says one token, `global.css` ships another.
- **Undefined tokens**: Components reference `var(--accent-text)` or `bg-(--ghost-surface)` that do not exist.
- **Shadow component systems**: 25 shadcn/Base UI primitives installed, yet the agent bypasses them with hand-rolled CSS classes (`.cf-panel`, `.cf-table`) and raw `<button>`/`<table>` markup.
- **Repeated arbitrary values**: `text-[11px]` copy-pasted 70 times instead of a semantic `@theme` token.

**Kanon** is a fast, repo-aware design-system guardrail for `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party registries). It auto-discovers `components.json` and `tsconfig.json` path aliases, follows multi-file CSS `@import` graphs in milliseconds via Rust-backed parsers (`oxc-parser`, `lightningcss`, `fdir`), and supports **watermark baseline freezing** so legacy repositories block new regressions immediately without stalling on historical debt.

## How Kanon Fits With `@shadcn/lint`

Kanon complements—rather than duplicates—single-file Tailwind linters such as `oxlint` + `@shadcn/lint`:

- **`@shadcn/lint` + `oxlint`**: Single-file class rules (`no-arbitrary-values`, `no-restyle`, one-off hardcoded colors like `bg-[#3b82f6]` or `text-white`).
- **Kanon**: Repository-wide component inventory, multi-file CSS token source-of-truth & undefined-token/utility checks (e.g. `text-caption`, `bg-chart-6`, `bg-(--missing)`), shadow-UI detection, watermark baseline freezing, `DESIGN.md` sync, and derived agent context.

## Severity Philosophy (Provable Errors Only)

| Tier           | Fails CI? | Default Rules                                                                                                            | Rationale                                                                                  |
| :------------- | :-------: | :----------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **`error`**    |    Yes    | `kanon/token-drift`, `kanon/undefined-token`, `kanon/undefined-utility`, `kanon/missing-css-entry`, `kanon/broken-asset` | 100% objective, provable mismatches                                                        |
| **`warn`**     |    No     | `kanon/shadow-ui`, `kanon/unused-primitive`, `kanon/repeated-arbitrary-value`, `kanon/invalid-ignore`                    | High-signal governance smells that may have intentional exceptions                         |
| **`advisory`** |    No     | `kanon/god-view`, `kanon/state-soup`                                                                                     | Heuristic guidance for AI agents (`.kanon/.cache/context.md`) and reports; never blocks CI |

## CLI Usage (`npx kanon-ui`)

```bash
# Detect components.json / tsconfig paths, run initial health check, and scaffold .kanon/
# Add --agents to inject Kanon's 6-line guardrail block into AGENTS.md
npx kanon-ui init --yes --agents

# Fast Git-incremental check (staged, unstaged, untracked, or against a base ref)
npx kanon-ui check --changed
npx kanon-ui check --changed origin/main

# Inspect a single UI primitive (by name or export) or CSS token on demand
npx kanon-ui inspect button
npx kanon-ui inspect CardHeader
npx kanon-ui inspect --primary

# Sync DESIGN.md token tables from CSS source of truth and refresh .kanon/.cache/
npx kanon-ui sync
npx kanon-ui sync --init-block

# Full repository health check (supports --json, --sarif, --html, --update-baseline)
npx kanon-ui check --cwd apps/web
npx kanon-ui check --cwd apps/web --update-baseline
npx kanon-ui check --cwd apps/web --json
npx kanon-ui check --cwd apps/web --sarif
npx kanon-ui check --cwd apps/web --html

# Emit derived inventory.json and semantic-grouped agent context (.kanon/.cache/context.md)
npx kanon-ui scan --cwd apps/web --write
```

Once installed as a devDependency (`pnpm add -D kanon-ui`), both `kanon` and `kanon-ui` binaries are available locally (e.g. `pnpm kanon check`).

See [docs/exit-codes.md](docs/exit-codes.md) for the 3-way CLI exit-code contract (`0` / `1` / `2`), `--fail-on-regression`, and the JSON Schema at [docs/report-schema.json](docs/report-schema.json).

### Inline Suppressions (Reason Required)

When an exception is intentional, suppress a single site with a mandatory `-- <reason>`:

```tsx
// kanon-ignore-next-line kanon/shadow-ui -- native submit button inside payment iframe
<button type="submit">Pay</button>
```

```css
/* kanon-ignore-next-line kanon/shadow-ui -- legacy print stylesheet card */
.print-card { ... }
```

## GitHub Actions (SARIF Inline PR Annotations)

Copy [docs/examples/kanon-ci.yml](docs/examples/kanon-ci.yml) into `.github/workflows/kanon.yml` to run `npx kanon-ui check --sarif` and upload inline findings to GitHub Code Scanning.

## Agent Skill

Point your coding agent to [skills/kanon/SKILL.md](skills/kanon/SKILL.md) (also bundled inside the `kanon-ui` npm package at `dist/skills/kanon/SKILL.md`) for the full closed-loop workflow (`scan --write` → `inspect` → `check --changed --json` → `sync`).

## Target Repository Footprint (`.kanon/`)

Kanon keeps the repository root clean with a single directory separating committed contracts from gitignored caches:

```text
<your-repo>/
└── .kanon/
    ├── config.json          # [committed] scan paths, rule severities, external token allowlist
    ├── baseline.json        # [committed] watermarked frozen legacy findings (optional)
    ├── specs/               # [committed, v0.4] per-view state & component specs
    ├── assets.json          # [committed, optional] asset manifest contract for @kanon-ui/asset plugin
    └── .cache/              # [gitignored] derived inventory.json, context.md, HTML reports
```

## Roadmap

See [ROADMAP.md](ROADMAP.md) for the full milestone plan from `v0.1.1` through `v1.0.0`:

- **M1 (`v0.1.1`)**: `kanon-ui` / `@kanon-ui/*` namespace, Node `^20.19.0 || >=22.12.0` runtime support, Turborepo monorepo discovery & Git-root SARIF, UTF-8 AST offsets, Tailwind v4 `@theme` & dark-scope accuracy.
- **M2 (`v0.2.0`)**: `kanon/dark-mode-asymmetry`, structural `kanon/shadow-ui` v2 + composite component inventory, `kanon/primitive-api-mismatch`, `kanon/facade-control`.
- **M3 (`v0.3.0`)**: `<80ms` cached incremental scanner + `kanon hook` / `kanon init --hooks` for Claude Code & Cursor.
- **M4 (`v0.4.0`)**: `@kanon-ui/verifier` (`playwright-core` + `sharp`) zero-baseline multi-state DOM geometry, WCAG contrast, `ariaSnapshot`, and WebP Contact Sheets.
- **M5 (`v1.0.0`)**: Public 10+1 OSS Battlefield Corpus (`BENCHMARKS.md`), composite GitHub Action, and `npx skills add` distribution.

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
