# Contributing to Kanon

Thank you for your interest in contributing to Kanon.

## Prerequisites

- Node.js `>= 22.18` (see `.nvmrc`) for monorepo build tooling (`tsdown`); the published `kanon-ui` CLI supports Node `^20.19.0 || >= 22.12.0`
- `pnpm` `12.x` (`corepack enable`)

## Setup

```bash
pnpm install
pnpm check
pnpm build
```

`pnpm install` automatically installs `lefthook` git hooks for pre-commit linting/formatting, commit message checks, and pre-push typechecking/tests.

## Commit & PR Title Convention

All commits and PR titles **must** use English-only Conventional Commits:

```text
<type>(<optional-scope>): <lowercase english description>
```

- Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`
- Header length: max 72 characters
- ASCII English only, lowercase description start, no trailing period
- Validated locally by `lefthook` (`scripts/check-commit-msg.mjs`) and remotely in GitHub Actions

## Pull Request Expectations

1. Keep PRs focused on a single problem or feature slice.
2. Add or update unit tests (Vitest) for every rule, schema, or bug fix.
3. Run `pnpm check` and `pnpm build` locally and report actual verification results in the PR description.
4. For new scanner rules, include both positive (violation) and negative (clean) fixtures to prevent false positives.
