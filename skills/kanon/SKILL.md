---
name: kanon
description: Keep AI coding agents faithful to an existing design system. Enforces repo-aware primitive reuse, semantic token fidelity, baseline-safe deterministic checks, and structured UI specs via the Kanon CLI.
---

# Kanon Workflow

Use this skill whenever creating or modifying production UI in a repository managed by Kanon (`.kanon/`).

## Mandatory Gate Order

1. **Sync inventory first**: Run `kanon scan --write` and read `.kanon/.cache/context.md` before designing or editing UI code. Never guess installed primitives, variants, or semantic CSS tokens.
2. **Reuse governed primitives and semantic tokens**:
   - Map every interactive region to installed primitives from `uiDir` before writing custom markup or CSS classes.
   - Reference only defined CSS tokens; when a visual reference conflicts with repository tokens, follow repository tokens.
   - Pay attention to `advisory` notes in `context.md` (oversized views, scattered `useState` hooks) and split or model explicit view states (`idle | loading | empty | error | ready`) proactively.
3. **Pass deterministic gates before finishing**:
   - Run `kanon check` (respecting `.kanon/baseline.json` in legacy repos) alongside project `oxlint` / `@shadcn/lint` and typecheck.
   - Resolve all `error` findings (`kanon/token-drift`, `kanon/undefined-token`) and avoid introducing new `warn` regressions (`kanon/shadow-ui`, `kanon/repeated-arbitrary-value`).
4. **Never hand-edit derived files**: `.kanon/.cache/*` is auto-generated; update source CSS/components and re-run `kanon scan --write`.
