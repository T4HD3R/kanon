<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/kanon-logo-horizontal-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/kanon-logo-horizontal-color.svg" />
    <img alt="Kanon" src="docs/assets/kanon-logo-horizontal-color.svg" height="44" />
  </picture>
</p>

> Deterministic Design Compiler, Surface Physics Engine, Anti-Slop AST Gate, and Zero-Friction Agent Harness.

When you prompt an AI coding agent—whether a frontier reasoning model or a fast small model—to build a **desktop app**, **mobile app**, or **high-density workspace**, it almost always falls back to two failure modes:

1. **Web SaaS Landing-Page Collapse**: `min-h-screen` document scroll, giant `py-24` centered Hero banners, 3-card feature grids, and 4-column marketing footers inside what was supposed to be an Electron/Tauri desktop workbench or a touch-first mobile app.
2. **Engineering & Aesthetic AI Slop**: Unprompted purple-indigo gradients, decorative `blur-3xl` orbs, Emoji-as-chrome-icons, `<Card>` nested inside `<Card>` (Box-in-Box clutter), 7 mixed font sizes in one component, jittering non-`tabular-nums` telemetry, hallucinated `--token` names, and no-op `onClick={() => {}}` facade buttons.

**Kanon 2.0 (`kanon-ui`)** cures both at the root. Instead of begging LLMs with 4,000-word taste prompts, Kanon **compiles** perceptual OKLCH token physics, emits **AST-locked Surface AppShells**, equips Claude Code & Cursor in **one command** with a zero-dependency `stdio` MCP server and `<80ms` silent self-healing hooks, and scores any repository's Design Fidelity in milliseconds via `npx kanon-ui autopsy`.

## Quickstart: 1-Command Agent Harness & Viral Autopsy

```bash
# 1. Score any existing React + Tailwind repo in <150ms (zero config, zero disk writes)
npx kanon-ui autopsy
npx kanon-ui autopsy --svg .kanon/.cache/autopsy.svg

# 2. Equip your repo for Claude Code & Cursor in one command:
#    Auto-infers surface, compiles OKLCH tokens + locked AppShell, warms cache,
#    and wires stdio MCP + <80ms PostToolUse/afterFileEdit hooks + SKILL.md + AGENTS.md
npx kanon-ui equip --surface desktop-app --canon macos-vibrancy

# 3. Compile or switch Surface Physics & Design Canons explicitly
npx kanon-ui architect --surface dense-workspace --canon linear-precision --intent "SQL Workbench"
npx kanon-ui canon list
npx kanon-ui canon use swiss-editorial
```

## Four Physical Application Surfaces & Locked AppShells

Kanon emits zero-runtime-dependency, RSC-safe `.tsx` compound AppShells directly into `src/components/kanon/` (shadcn-style ownership) and seals their viewport physics (`h-dvh`, `overflow-hidden`, `[-webkit-app-region:drag]`, `env(safe-area-inset-*)`, 44px touch targets) in `.kanon/lock.json` via a formatting-invariant `oxc-parser` AST structural hash (`kanon/shell-tamper`):

| Surface Archetype     | Emitted Compound AppShell                                                                            | Enforced Viewport & Spatial Physics                                                                | Default MIT Canon  |
| :-------------------- | :--------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- | :----------------- |
| **`desktop-app`**     | `DesktopWindowShell` (`Titlebar`, `Rail`, `Sidebar`, `Canvas`, `Inspector`, `StatusBar`)             | `h-dvh w-screen overflow-hidden select-none`, macOS traffic-light drag inset, pane-isolated scroll | `macos-vibrancy`   |
| **`dense-workspace`** | `DenseWorkspaceShell` (`Sidebar`, `Stage`, `CommandHeader`, `SplitView`, `MasterPane`, `DetailPane`) | `h-dvh overflow-hidden`, 13px compact chrome, `1px` luminance hairlines, master-detail split       | `linear-precision` |
| **`mobile-app`**      | `MobileTabSheetShell` (`SafeHeader`, `Viewport`, `BottomSheet`, `ThumbTabBar`, `TabItem`)            | `h-dvh overscroll-none`, `safe-area-inset-*`, `>= 44x44px` thumb-zone hit targets, wide-table ban  | `ios-tactile`      |
| **`editorial-web`**   | `SwissEditorialShell` (`Masthead`, `GridStage`, `IndexRail`, `PrimaryColumn`, `Colophon`)            | 12-column asymmetric Swiss grid, crisp structural rules, high-contrast typographic hierarchy       | `swiss-editorial`  |

Need to intentionally customize a locked AppShell's root physics as a human? Run `npx kanon-ui unlock` (and `npx kanon-ui unlock --relock` to re-seal your custom structure).

## 22 Deterministic Rules Across 3 Severity Tiers

Kanon complements single-file class linters (`oxlint` + `@shadcn/lint`) with repository-wide cross-file token, primitive, topology, and anti-slop AST rules:

| Tier           |             Fails CI?              | Rules                                                                                                                                                                                                                                                                                                                                     |
| :------------- | :--------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`error`**    |              **Yes**               | `kanon/shell-tamper`, `kanon/primitive-api-mismatch`, `kanon/token-drift`, `kanon/undefined-token`, `kanon/undefined-utility`, `kanon/missing-css-entry`, `kanon/broken-asset`                                                                                                                                                            |
| **`warn`**     | No (unless `--fail-on-regression`) | `kanon/surface-topology-mismatch`, `kanon/nested-card-entropy`, `kanon/slop-cliche`, `kanon/typographic-entropy`, `kanon/missing-tabular-nums`, `kanon/dark-mode-asymmetry`, `kanon/dark-shadow-elevation`, `kanon/facade-control`, `kanon/shadow-ui`, `kanon/unused-primitive`, `kanon/repeated-arbitrary-value`, `kanon/invalid-ignore` |
| **`advisory`** |                 No                 | `kanon/optical-radius-mismatch`, `kanon/god-view`, `kanon/state-soup`                                                                                                                                                                                                                                                                     |

### Reasoned Inline Suppressions

When an exception is genuinely intentional, suppress a single site with a mandatory `-- <reason>`:

```tsx
// kanon-ignore-next-line kanon/shadow-ui -- native submit button inside payment iframe
<button type="submit">Pay</button>
```

## Zero-Dependency `stdio` MCP Server & `<80ms` Silent Hooks

`kanon-ui` bundles `@kanon-ui/mcp` with **zero** external MCP SDK bloat (`node:readline` newline-delimited JSON-RPC 2.0), exposing 5 surgical tools:

- **`kanon_architect`**: Compile OKLCH CSS tokens, scaffold locked AppShells, and emit `<350-token` `.kanon/.cache/blueprint.md`.
- **`kanon_inspect`**: On-demand lookup for any UI primitive, AppShell slot, composite component, or `--css-token`.
- **`kanon_check`**: `<80ms` file-hash cached incremental AST gate with structured `DiagnosticFix` payloads.
- **`kanon_autopsy`**: 0–100 Design Fidelity Score & 5-pillar AI Slop breakdown.
- **`kanon_verify`**: Headless Chromium DOM geometry, hit-target, contrast & density verification + WebP Contact Sheet (requires optional `playwright-core` and optionally `sharp`).

## Full CLI Reference (`npx kanon-ui`)

```bash
# Agent Harness & Design Compiler (v2)
npx kanon-ui equip [--surface <surface>] [--canon <id>] [--ide all|claude|cursor]
npx kanon-ui unequip
npx kanon-ui architect [--surface <surface>] [--canon <id>] [--hue <0..360>] [--restore-shells]
npx kanon-ui canon <list|use|add|verify>
npx kanon-ui unlock [shell] [--relock]
npx kanon-ui autopsy [--json | --markdown] [--svg [path]]
npx kanon-ui hook [--agent claude|cursor]
npx kanon-ui mcp
npx kanon-ui verify <http-url> [--view <id>] [--json]

# Design-System Governance & CI Gates (100% v0.1 compatible)
npx kanon-ui init --yes --agents
npx kanon-ui scan [--write] [--json]
npx kanon-ui inspect <ComponentOrToken> [--json]
npx kanon-ui sync [--init-block] [--json]
npx kanon-ui check [--changed [base]] [--update-baseline] [--fail-on-regression] [--json | --sarif | --html]
```

See [docs/exit-codes.md](docs/exit-codes.md) for the 3-way exit-code contract (`0` / `1` / `2`) and JSON Schemas (`docs/report-schema.json`, `docs/config-schema.json`, `docs/canon-schema.json`).

## Target Repository Footprint (`.kanon/`)

```text
<your-repo>/
├── src/components/kanon/    # [committed] zero-dependency RSC-safe TSX Surface AppShells
└── .kanon/
    ├── config.json          # [committed] surface, active canon, paths, rule severities, registry host
    ├── canon.json           # [committed] locked CanonManifest (100% offline deterministic)
    ├── lock.json            # [committed] normalized AST structural hashes for locked AppShells
    ├── baseline.json        # [committed, optional] watermarked frozen legacy findings
    ├── specs/               # [committed] compiled per-view UI specs (<viewId>.json)
    └── .cache/              # [gitignored] blueprint.md (<350 tokens), inventory.json, context.md, SVGs & Contact Sheets
```

## Architecture & Packages

- **`kanon-ui`** (`packages/cli`): Standalone MIT CLI & bundled MCP server (`commander`, `oxc-parser`, `lightningcss`, `tinyglobby`, `picocolors`, `zod`).
- **`@kanon-ui/core`** (`packages/core`): Zod v4 schemas, error taxonomy, and Draft 2020-12 JSON Schema generators.
- **`@kanon-ui/compiler`** (`packages/compiler`): OKLCH gamut/contrast solver, 4 MIT Canons, TSX AppShell templates, AST hash lock, `<350-token` blueprint, offline local Canon resolver.
- **`@kanon-ui/scanner`** (`packages/scanner`): 22 AST/CSS/Markdown rules, `<80ms` delta cache, SARIF 2.1.0, HTML reports, and `autopsy` engine.
- **`@kanon-ui/mcp`** (`packages/mcp`): Zero-SDK JSON-RPC 2.0 `stdio` MCP protocol & 5 tool handlers.
- **`@kanon-ui/verifier`** (`packages/verifier`): Optional live browser DOM geometry oracles (`playwright-core` + `sharp`).

## Contributing & License

Please read [CONTRIBUTING.md](CONTRIBUTING.md), [ROADMAP.md](ROADMAP.md), and [AGENTS.md](AGENTS.md) before opening a pull request.

[MIT](LICENSE)
