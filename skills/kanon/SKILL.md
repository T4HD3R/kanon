---
name: kanon
description: Production UI engineering workflow for AI coding agents. Enforces repo-aware component reuse, semantic token fidelity, explicit UI state matrices, deterministic checks, and style-locked asset generation via the Kanon CLI.
---

# Kanon Workflow

Use this skill whenever creating or modifying production UI in a repository managed by Kanon (`.kanon/`).

## Mandatory Gate Order

1. **Sync inventory first**: Run `kanon scan` (or read `.kanon/.cache/context.md`) before designing or writing any UI code. Never guess available primitives or tokens.
2. **Write a UI spec before JSX**: Create or update `.kanon/specs/<feature>.json` defining:
   - `surface` (`marketing | workspace | admin | mobile`)
   - `reuseMap` (map each region to existing primitives first; justify any new primitive)
   - `stateMatrix` (explicit `loading`, `empty`, `error`, and `ready` handling using shared state primitives)
3. **Generate style-locked assets via CLI (when needed)**: Check `.kanon/assets.json` for reusable assets before calling `kanon asset gen --preset <name>`. Never invent ad-hoc art styles or raw external stock URLs.
4. **Implement within guardrails**: Reuse mapped components and semantic tokens only. When visual references conflict with design tokens, follow repository tokens.
5. **Pass deterministic gates**: Run `kanon check` (plus project `oxlint` / `@shadcn/lint` and typecheck) and resolve all errors.
6. **Verify across states**: Run `kanon verify` to inspect desktop/mobile views across `ready`, `loading`, `empty`, `error`, and overflow states before marking work done.
