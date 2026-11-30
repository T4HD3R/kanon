## Summary

<!-- Describe what changed and why in 2-4 concise bullet points. -->

-

## Linked Issue

<!-- e.g. Closes #123 -->

## Scope & Impact

- [ ] `@kanon-ui/core` (schemas / contracts)
- [ ] `@kanon-ui/scanner` (AST / CSS parsing / rules)
- [ ] `kanon-ui` CLI
- [ ] `skills/` or documentation
- [ ] Tooling / CI

## Verification

<!-- Report only checks you actually ran and their real outcomes. -->

- [ ] `pnpm check` (`oxlint`, `oxfmt --check`, `typecheck`, `vitest`, `knip`)
- [ ] `pnpm build`
- [ ] Real-repo read-only smoke test (if scanner/rule changed): <!-- command & summary -->

## Checklist

- [ ] PR title and all commits follow English-only Conventional Commits (`<type>(<scope>): <description>`)
- [ ] Added unit tests covering both positive and negative cases (for bug fixes or new rules)
- [ ] No unrelated refactors, hardcoded secrets, or silent error fallbacks
