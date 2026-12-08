---
name: kanon
description: Deterministic Design Compiler, Surface Physics Engine, and Anti-Slop UI Harness. Use before creating or editing any frontend UI, desktop app, mobile app, workspace, or web page.
---

# Kanon Design Compiler Workflow

## 1. Architect Before Writing UI Code (Mandatory on New Apps / Views)

- Never translate a natural-language UI prompt directly into Landing-Page JSX.
- First call MCP tool `kanon_architect` (or `npx kanon-ui architect --surface <desktop-app|dense-workspace|mobile-app|editorial-web> --canon <id>`).
- Read `.kanon/.cache/blueprint.md` (`<350 tokens`) and compose the generated locked AppShell from `src/components/kanon/*` using its named slots (`Titlebar`, `Sidebar`, `Canvas`, `StatusBar`, `ThumbTabBar`, etc.).
- Never delete or bypass locked AppShell viewport classes (`.kanon/lock.json` enforces `kanon/shell-tamper`).

## 2. Inspect Installed Primitives & Tokens on Demand

- Call `kanon_inspect` (or `npx kanon-ui inspect <ComponentOrToken>`) before wiring primitives, AppShells, or CSS custom properties.
- Reuse every matching primitive in `uiDir` and `compositeDirs`; never hand-roll raw `<button>`, `<input>`, `<table>`, or `fixed inset-0` modals.

## 3. Obey Anti-Slop Aesthetic & Surface Physics

- Zero marketing Hero banners (`py-20`, centered `text-5xl`), 3-card feature grids, or web footers inside `desktop-app`, `dense-workspace`, or `mobile-app`.
- Max bordered-card nesting depth = `1` (never nest `<Card>` inside `<Card>`; divide inner sections with `border-b border-border` hairlines or `bg-surface-2` luminance steps).
- Add `tabular-nums` to all numeric metrics, counters, timestamps, prices, and table columns.
- Model explicit `loading`, `empty`, `error`, and `ready` states; never ship no-op `onClick={() => {}}` facade controls.

## 4. Self-Heal via `<80ms` Gate

- Run `kanon_check` (`npx kanon-ui check --changed --json`) after UI edits and apply every returned `fix` object before finishing.
- Never hand-edit derived files under `.kanon/.cache/*`.
