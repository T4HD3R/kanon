# Kanon Roadmap

> Keep AI coding agents faithful to your existing design system.

**Kanon** is distributed as the standalone **`kanon-ui`** CLI package (exposing both `kanon` and `kanon-ui` binaries) backed by modular **`@kanon-ui/*`** workspace packages (`@kanon-ui/core`, `@kanon-ui/scanner`, `@kanon-ui/verifier`, and the future separate `@kanon-ui/asset` plugin). Target repository contracts remain under `.kanon/` with `kanon/*` rule IDs.

## Positioning & Complementary Boundary

Kanon complements single-file Tailwind class linters (`oxlint` + `@shadcn/lint`) instead of duplicating them:

- **`oxlint` + `@shadcn/lint`**: Single-file class rules (`no-restyle`, `no-raw-colors`, `no-arbitrary-values`, `no-inline-styles`, `no-unknown-classes`).
- **Kanon (`kanon-ui`)**: Repository-level design-system governance and zero-baseline UI verification—cross-layer `:root` / `.dark` / `@theme` / `DESIGN.md` token integrity, monorepo primitive + composite component inventory, structural Shadow UI & facade-control detection, watermark baseline freezing, deterministic agent lifecycle hooks, and multi-state DOM geometry / Contact Sheet verification.

## Milestones

Each milestone is independently shippable and production-usable on its own.

### M1 (`v0.1.1`) — Namespace Cutover, Engine Precision & Monorepo Hardening

- **Distribution & compatibility**: Publish under `kanon-ui` / `@kanon-ui/*` with dual `kanon` + `kanon-ui` binaries; align published CLI runtime to `node: "^20.19.0 || >=22.12.0"` (`commander@^14.0.3`); expand CI across Linux, macOS, and Windows with Node 20.19 / 22.12 / 24 runtime smoke checks.
- **Monorepo zero-config discovery**: Detect Git/workspace roots (`pnpm-workspace.yaml`, `workspaces`, `.git`) so `apps/web` safely resolves `../../packages/ui` CSS & primitives, `pnpm` `catalog:` versions, package-based `tsconfig` `extends`, workspace UI package `exports`, and Git-root-normalized SARIF URIs without `../` traversal.
- **Zero false-green guarantees**: Emit provable `kanon/missing-css-entry` errors when an explicitly configured CSS entry is missing on disk; validate `.kanon/assets.json` (`kanon/broken-asset`) when present; enforce workspace boundary checks on `--html [path]`.
- **AST, CSS v4 & Markdown accuracy**: UTF-8 byte-offset line mapping for `oxc-parser` (accurate CJK/emoji TSX lines), string-aware comment stripping, pure `@theme` value extraction (`inline`/`static`/`default`/`reference`), `@media (prefers-color-scheme: dark)` & `[data-theme="dark"]` separation, package CSS `@import` resolution, `uiDir` undefined-token checks, type-only import filtering, per-component `state-soup`, and code-fence-aware `DESIGN.md` light + dark drift syncing.

### M2 (`v0.2.0`) — High-Signal VibeCoding Guardrails & Composite Inventory

- **`kanon/dark-mode-asymmetry` (`warn`)**: Flag semantic color/surface tokens declared in `:root` that lack `.dark` / `prefers-color-scheme: dark` / `light-dark()` counterparts.
- **`kanon/shadow-ui` v2 (`warn`)**: Remove the `usageCount === 0` blind spot on custom CSS classes; exempt Radix `asChild`, Base UI `render={<.../>}`, and hidden/sr-only inputs; add JSX structural shadow detection (e.g., hand-rolled `fixed inset-0 z-50` overlays bypassing `<Dialog>`/`<Sheet>`); auto-index shared composite components (`compositeDirs`) into `.kanon/.cache/context.md` and `kanon inspect`.
- **`kanon/primitive-api-mismatch` (`error`)**: Catch Radix vs Base UI dialect mix-ups (`asChild` on Base UI / `render` on Radix) and hallucinated static `cva`/`tv` variant literals.
- **`kanon/facade-control` (`warn`)**: Catch no-op interactive controls (`onClick={() => {}}`, `console.log`-only handlers, `href="#"` action links, unhooked buttons).
- **Active `SurfaceProfile` presets**: Wire `.kanon/config.json#surface` (`workspace | admin | marketing | mobile`) to profile-appropriate thresholds.

### M3 (`v0.3.0`) — `<80ms` Incremental Graph & Deterministic Agent Hooks

- **File-hash cached incremental scanner**: Reuse `.kanon/.cache/inventory.json` file metadata so `check --changed` and hook checks re-parse only edited files in `<80ms` even on 5,000-file monorepos, with accurate changed-file SARIF anchoring.
- **`kanon hook` & `kanon init --hooks`**: Zero-token-tax `PostToolUse` / `Stop` hooks for Claude Code and Cursor (`exit 0` silent when clean; `exit 2` with compact `<300`-token `stderr` fix directive on new regressions).

### M4 (`v0.4.0`) — Zero-Baseline Multi-State UI Verifier (`@kanon-ui/verifier`)

- **Isolated optional package**: Keep core `kanon-ui` zero-browser; load `@kanon-ui/verifier` (`playwright-core` + `sharp`) on demand via `kanon spec` and `kanon verify`.
- **Zero-baseline runtime oracles (`<50ms`/state)**: Single Chromium context across `(light, dark) × (390×844 mobile, 1440×900 desktop) × (empty, loading, error, ready, overflow)` checking horizontal/container overflow (`scrollWidth > clientWidth`), `elementFromPoint` hit-target occlusion, `<24×24px` targets, computed dark-mode response + WCAG 2.x contrast ratios, and Playwright `ariaSnapshot` structure.
- **Single-image Contact Sheet**: Stitch labeled state frames with `sharp` into `.kanon/.cache/verify/<view>-sheet.webp` for 1-glance PR review and low-token VLM verification.

### M5 (`v1.0.0`) — Battlefield Corpus, GitHub Action & Ecosystem Distribution

- **Public Battlefield Corpus CI (`BENCHMARKS.md`)**: Continuous read-only benchmarks across 10 real-world OSS React + Tailwind + shadcn/Base UI repositories (`shadcn-ui/ui`, `cosscom/ui`, `openstatusHQ/openstatus`, `calcom/cal.com`, `makeplane/plane`, `langfuse/langfuse`, `satnaing/shadcn-admin`, `vercel/ai-chatbot`, `midday-ai/midday`, `documenso/documenso`), 1 non-Tailwind negative control (`twentyhq/twenty`), and a 50-case mutated AI-slop suite.
- **Acceptance targets**: `0` crashes, `0%` effective false positives on `error` rules, `<5%` effective false positives on `warn` rules, `>=90%` recall on mutated slop, `<200ms` (500 files) / `<1.5s` (5,000 files) full scans, `<80ms` hook checks, `<3.5s` 8-state verification.
- **Turnkey distribution**: Root composite GitHub Action (`action.yml`) with caching, SARIF upload, and PR Contact Sheet summaries, plus `npx skills add T4HD3R/kanon` compatibility.
