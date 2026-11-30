# AGENTS.md

Engineering contract for AI coding agents and human contributors working on **Kanon**.

## 1. Project Mission & Positioning

**Kanon** keeps AI coding agents faithful to your existing design system, anchored first on `React + TypeScript + Tailwind CSS v4 + shadcn/ui` (Radix UI, Base UI, and third-party shadcn registries such as `@coss`).

- **Complement, do not duplicate `@shadcn/lint`**: Leave single-file Tailwind class linting (`no-arbitrary-values`, `no-restyle`) to `oxlint` + `@shadcn/lint`. Kanon owns repository-level guarantees: component inventory, token source-of-truth drift, undefined-token detection, shadow-UI detection, baseline debt freezing, and (in v0.2) state-matrix specs + multi-state visual verification.
- **Keep core light; asset generation stays a separate plugin**: Core Kanon (`kanon-ui` CLI, exposing `kanon` and `kanon-ui` binaries) must stay zero-GPU and runnable via `npx kanon-ui` in milliseconds. Core only maintains the `.kanon/assets.json` manifest contract; image/video generation pipelines belong in a separate `@kanon-ui/asset` plugin.
- **Provable-only CI errors**: Default `error` rules must be objectively provable (`kanon/token-drift`, `kanon/undefined-token`). Subjective/contextual smells default to `warn`, and heuristic complexity rules (`kanon/god-view`, `kanon/state-soup`) default to `advisory` (never blocking CI).
- **Zero-pollution target footprint**: All target-repo artifacts live under `.kanon/`. Committed contracts (`config.json`, `baseline.json`, `specs/*.json`, `assets.json`) are strictly separated from gitignored derived artifacts (`.kanon/.cache/*`). Derived docs (`.kanon/.cache/context.md`) are always generated from code and tokens—never hand-maintained.

## 2. Locked Tech Stack Contract

Do not introduce redundant libraries outside this stack without explicit approval:

- **Monorepo & quality**: `pnpm` (v12+), `turbo`, `typescript` (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`), `oxlint`, `oxfmt`, `vitest`, `knip`, `lefthook`, `tsdown`, `@changesets/cli`
- **High-performance scanning core** (`packages/scanner`, `@kanon-ui/scanner`): `tinyglobby` (`fdir`), `oxc-parser` (Rust NAPI), `lightningcss` (Rust NAPI)
- **Schemas & contracts** (`packages/core`, `@kanon-ui/core`): `zod` v4
- **CLI** (`packages/cli`, `kanon-ui`): `commander`, `picocolors`
- **Future verifier** (`packages/verifier`, `@kanon-ui/verifier`, planned): `sharp`, `playwright-core` (optional peer)

## 3. Scope, Simplicity & Code Quality

- **Minimal viable vertical slice first**: Deliver the requested end-to-end behavior cleanly; do not ship fake/no-op controls, unrelated refactors, opportunistic formatting churn, or unrequested planning docs.
- **Straight-line logic over premature abstraction**: Follow existing repo style. Clean up dead code created by your own change, but do not delete unrelated pre-existing dead code unless asked. Extract abstractions only for genuine reuse or isolated complexity; do not add unrequested config flags or flexibility.
- **Comments explain intent and constraints**: Explain _why_, not _what_. Document non-obvious thresholds with rationale, mark workarounds with their reason and removal condition, and include concrete reasons on any `TODO`/`FIXME`.

## 4. Trust Boundaries & Failure Discipline

- **Validate at boundaries, trust typed internals**: Validate all external inputs (CLI flags, JSON files, scanned configs, baseline files) at the entry boundary with Zod schemas. Keep internal functions operating on validated, strongly typed values without redundant defensive null checks at every layer.
- **No silent fallbacks or fake success**: Never swallow exceptions, fabricate default empty results to mask failures, or turn broken scans into passing checks. Preserve actionable diagnostic context (file path, rule ID, expected vs. actual) without leaking secrets.
- **Security & hygiene**: Never hardcode secrets or tokens. Escape all untrusted strings in HTML reports. Normalize and bound filesystem paths before writing into target repositories.

## 5. Evidence-Driven Verification

- **Reproduce before fixing**: For bugs or false positives/negatives in scanner rules, add a minimal fixture or unit test reproducing the issue before fixing, then verify after.
- **Distinguish verification scopes**: Clearly separate unit tests, real-repo read-only scans, and browser runs. Partial checks do not imply full pass; cancelled or timed-out runs must never be reported as passing.
- **Mandatory gate before completion**: Run `pnpm check` (`oxlint`, `oxfmt --check`, `typecheck`, `vitest`, `knip`) and `pnpm build`. Re-run affected checks after every edit.

## 6. Git, Commit & PR Hygiene

- **Standard delivery workflow**: Develop on a new dedicated branch (e.g. `feat/...`, `fix/...`), commit changes in logical batches, perform a code review before publishing, open a GitHub PR, verify all CI checks pass, and merge into `main`.
- **Reversible local edits directly; confirm destructive or external actions**: Never push, open PRs, publish packages, or delete/overwrite unrelated files without explicit maintainer confirmation.
- **English-only Conventional Commits** (enforced locally via `lefthook` and remotely in GitHub Actions):
  - Format: `<type>(<optional-scope>): <lowercase english description>`
  - Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`
  - Rules: ASCII English only, max 72 characters in header, no trailing period.
