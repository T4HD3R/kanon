# kanon-ui

## 0.1.1

### Patch Changes

- 82830ea: Cut over CLI distribution to `kanon-ui` (exposing both `kanon` and `kanon-ui` binaries) with Node `^20.19.0 || >=22.12.0` runtime support, monorepo discovery, Tailwind CSS v4 `@theme` & AST accuracy, and Canon Counterpoint brand mark integration. Add `kanon/missing-css-entry`, `kanon/broken-asset`, `kanon/undefined-utility`, and `kanon/invalid-ignore` rules; enforce the 3-way CLI exit-code contract (`0`/`1`/`2`), `--fail-on-regression`, `docs/report-schema.json`, discriminated `DiagnosticFixSchema`, and `inspect` token utility usage tracking; and harden workspace path/symlink boundaries, UTF-16 emoji comment masking, and linear-time ignore directive parsing.
