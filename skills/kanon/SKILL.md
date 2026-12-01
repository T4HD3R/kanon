---
name: kanon
description: Keep AI coding agents faithful to an existing design system. Enforces repo-aware primitive reuse, semantic token fidelity, incremental diff checks, on-demand inspection, and structured self-fixes via the Kanon CLI.
---

# Kanon Workflow

Use this skill whenever creating or modifying production UI in a repository managed by Kanon (`.kanon/`) or using `React + TypeScript + Tailwind CSS v4 + shadcn/ui`.

## Closed-Loop Gate Order

### 1. Sync & Read Design Context First

- Run `npx kanon-ui scan --write` and read `.kanon/.cache/context.md` before designing or editing UI code.
- `context.md` lists every installed primitive with its exact import path, exports, and variants, plus every CSS token grouped semantically (`Surface`, `Color`, `Typography`, `Radius & Spacing`, `Other`).
- Never guess installed component names, variant props, or `--token` names from memory.

### 2. Inspect Primitives & Tokens on Demand

- Before wiring a specific component or custom property, run `npx kanon-ui inspect <target>` instead of loading full JSON inventories:
  - Primitive by name or exported symbol: `npx kanon-ui inspect button` or `npx kanon-ui inspect CardHeader`
  - CSS token (including `@theme`-mapped Tailwind utility usages): `npx kanon-ui inspect --primary`
  - Machine-readable output: append `--json`

### 3. Implement Faithfully to Repository Source of Truth

- Map every interactive region to installed primitives (`uiDir`) using the import path shown in `context.md` / `inspect`.
- Reference only defined CSS tokens and valid Tailwind `@theme` utilities; when a visual mockup conflicts with repository tokens, follow repository tokens (or explicitly update the CSS source of truth first).
- Act on `advisory` signals (`kanon/god-view`, `kanon/state-soup`) proactively by decomposing large views and modeling explicit view states (`idle | loading | empty | error | ready`).
- For rare, genuinely intentional exceptions, add an explicit reasoned inline ignore (never omit `-- <reason>`, or `kanon/invalid-ignore` will warn):
  - TSX/JS: `// kanon-ignore-next-line kanon/shadow-ui -- <concrete reason>`
  - CSS: `/* kanon-ignore-next-line kanon/shadow-ui -- <concrete reason> */`

### 4. Verify Incrementally & Apply Structured Fixes

- During iteration, run the fast Git-incremental gate:
  ```bash
  npx kanon-ui check --changed --json
  ```
- Inspect every returned diagnostic and apply its structured `fix` (discriminated by `fix.kind`: `run-command`, `define-token`, `replace`, `add-import-and-replace`, `review`, or `refactor`):
  - **`kanon/token-drift`**: Run `npx kanon-ui sync` (updates managed `<!-- kanon:tokens:start/end -->` blocks or drifted inline rows in `DESIGN.md` and refreshes `.kanon/.cache/`).
  - **`kanon/undefined-token` / `kanon/undefined-utility`**: Replace with a valid semantic token or candidate from `fix.candidates`, or define `fix.target` in `fix.file` (`fix.block`).
  - **`kanon/shadow-ui` / `kanon/repeated-arbitrary-value`**: Replace with the suggested installed primitive (`fix.import` + `fix.replacement`) or `@theme` token across all listed `locations`.
  - **`kanon/unused-primitive`**: Treated as `fix.kind: "review"` — verify whether it is kept for future use or referenced dynamically before ever removing it.
- Before finishing or opening a PR, run the full check alongside single-file linting and typechecking:
  ```bash
  npx kanon-ui check
  ```

### 5. Never Hand-Edit Derived Caches

- `.kanon/.cache/*` (`inventory.json`, `context.md`, HTML reports) is strictly derived and gitignored.
- Always edit source CSS/components/docs and regenerate with `npx kanon-ui scan --write` or `npx kanon-ui sync`.
