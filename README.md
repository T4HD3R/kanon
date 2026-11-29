# Kanon

> The canonical UI engineering harness and asset pipeline for AI coding agents.

Most AI UI skills only help you generate a flashy one-off landing page. The moment an AI agent enters a real, long-lived codebase—with existing components, semantic tokens, multiple surfaces, and asynchronous states—it drifts into **engineering-grade AI slop**:

- **Doc-to-code drift**: `DESIGN.md` says one token, `global.css` ships another.
- **Shadow component systems**: 25 shadcn/Base UI primitives installed, yet the agent bypasses them with hand-rolled CSS classes and raw `<div/button>` wrappers.
- **Happy-path tunnel vision**: Data views ship without explicit `loading`, `empty`, `error`, or overflow states.
- **Disconnected visuals**: Stock photos and inconsistent illustrations across sessions.

**Kanon** turns those implicit frontend engineering standards into a fast, deterministic, repo-aware harness for `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party registries).

## How Kanon Fits With `@shadcn/lint`

Kanon complements—rather than duplicates—single-file Tailwind linters such as `oxlint` + `@shadcn/lint`:

- **`@shadcn/lint` + `oxlint`**: Single-file class rules (`no-arbitrary-values`, `no-restyle`).
- **Kanon**: Repository-wide component inventory, shadow-UI detection, token drift checks, explicit UI state-matrix specs, multi-state Playwright contact-sheet verification, and style-locked local/cloud asset generation.

## Target Repository Footprint (`.kanon/`)

Kanon keeps the target repo root clean with a single directory and a strict split between committed contracts and gitignored derived artifacts:

```text
<your-repo>/
└── .kanon/
    ├── config.json          # [committed] surface profiles, scan targets, rule severities, asset adapter
    ├── tokens.json          # [committed, optional] W3C DTCG semantic token source of truth
    ├── specs/               # [committed] per-view UI specs (component mapping + explicit state matrix)
    ├── assets.json          # [committed] generated asset manifest (reuse index, no binaries)
    ├── presets/             # [committed] brand anchor references & generation presets
    └── .cache/              # [gitignored] derived inventory.json, context.md, reports, verify sheets
```

## Planned CLI Surface

| Command        | Purpose                                                                                                                            |
| :------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| `kanon init`   | Detect Tailwind v4 / shadcn setup and scaffold `.kanon/config.json`                                                                |
| `kanon scan`   | Parse primitives and tokens via `oxc-parser` + `lightningcss` into `.kanon/.cache/inventory.json` and `context.md`                 |
| `kanon spec`   | Scaffold and validate structured UI specs (`surface` + `reuseMap` + `stateMatrix`)                                                 |
| `kanon check`  | Run deterministic engineering gates (shadow UI, unused primitives, token drift, repeated arbitrary values, missing state coverage) |
| `kanon asset`  | Generate style-locked visual assets via pluggable ComfyUI (e.g. MiniMax H3 / Qwen-Image 2.1 / HunyuanImage) or Cloud adapters      |
| `kanon verify` | Capture multi-viewport, multi-state Playwright screenshots stitched into a labeled contact sheet                                   |

## High-Performance Architecture

Kanon uses TypeScript (ESM, Node 22+) for orchestration and delegates CPU-heavy work to Rust/C++ native bindings:

- **File discovery**: `tinyglobby` (`fdir`)
- **JS/TS/JSX AST**: `oxc-parser`
- **CSS / Tailwind v4**: `lightningcss`
- **Schemas**: `zod` v4
- **Build & QA**: `pnpm`, `turbo`, `tsdown`, `oxlint`, `oxfmt`, `vitest`, `knip`, `lefthook`

## Monorepo Layout

```text
packages/
├── core/        # Zod v4 schemas, .kanon/ path contracts, shared diagnostic types
├── scanner/     # Fast static scanning & rule evaluation engine
└── cli/         # `kanon` CLI entrypoint
skills/
└── kanon/       # Standard Agent Skill (SKILL.md)
scripts/         # Repository tooling (commit convention validator)
```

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
