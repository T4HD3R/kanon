# Kanon Exit Codes & Error Contract

Kanon CLI commands follow a strict 3-way exit code contract so CI pipelines, MCP hosts, and AI coding agents can reliably distinguish a clean pass, a design-system or surface-physics gate failure, and a usage or runtime error.

## Exit Codes

| Exit Code | Meaning                             | Typical Causes                                                                                                                                                                                                                                                                                                                                                                                                            |
| :-------: | :---------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
|  **`0`**  | **Pass**                            | No blocking findings (`errors === 0`, and no blocking regressions when `--fail-on-regression` is active). `warn` and `advisory` diagnostics still exit `0` by default. `kanon hook` emits strictly `0` bytes on `stdout`/`stderr` and exits `0` on a clean pass.                                                                                                                                                          |
|  **`1`**  | **Gate Failure / Not Found**        | One or more `error`-tier diagnostics (`kanon/shell-tamper`, `kanon/primitive-api-mismatch`, `kanon/token-drift`, `kanon/undefined-token`, `kanon/undefined-utility`, `kanon/missing-css-entry`, `kanon/broken-asset`), any baseline regression under `--fail-on-regression`, `kanon verify` DOM geometry errors, or `kanon inspect <target>` found no matching component or token.                                        |
|  **`2`**  | **Usage / Config / Hook / Runtime** | Nonexistent `--cwd`, empty directory with no scannable UI surface (unless `--allow-empty`), `--changed` outside Git or with an unknown ref, conflicting flags, invalid `.kanon/config.json` / `.kanon/canon.json` / `.kanon/lock.json` / `.kanon/baseline.json`, unsafe URL on `kanon verify`, missing optional `playwright-core` on `kanon verify`, or `kanon hook` blocking a new error/regression for agent self-heal. |

## Structured JSON Error Envelope

When `--json`, `--sarif`, or `--format json|sarif` is passed and an exit-code `2` error occurs, Kanon writes a valid JSON error envelope to `stdout` instead of a bare stack trace:

```json
{
  "schemaVersion": 1,
  "error": {
    "code": "KANON_GIT_BAD_REF",
    "message": "Unknown git base ref \"nosuchref\".",
    "hint": "Verify the ref exists locally (e.g. git fetch origin) or omit the ref to diff against HEAD."
  }
}
```

In human text mode, errors print a single concise line to `stderr` (`✗ [<CODE>] <message>`). Set `DEBUG=kanon` to include full stack traces when debugging.

## Stable Error Codes

| Code                           | Meaning                                                                                                            |
| :----------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| `KANON_INVALID_CWD`            | `--cwd` path does not exist or is not a directory.                                                                 |
| `KANON_NO_SURFACE`             | Scanned directory has `0` source files, no CSS entry, and `0` UI primitives (pass `--allow-empty` if intentional). |
| `KANON_GIT_NOT_REPO`           | `--changed` was invoked outside a Git repository.                                                                  |
| `KANON_GIT_BAD_REF`            | `--changed <ref>` could not resolve `<ref>` as a Git commit.                                                       |
| `KANON_CONFLICTING_FLAGS`      | Incompatible CLI options were passed together or an unknown CLI option was given.                                  |
| `KANON_INVALID_CONFIG`         | `.kanon/config.json`, `components.json`, or `tsconfig.json` failed JSON/schema parsing.                            |
| `KANON_INVALID_BASELINE`       | `.kanon/baseline.json` failed JSON/schema parsing.                                                                 |
| `KANON_INVALID_CANON`          | `.kanon/canon.json` or local Canon manifest failed JSON/schema validation.                                         |
| `KANON_INVALID_LOCK`           | `.kanon/lock.json` failed JSON/schema validation or referenced a missing locked shell.                             |
| `KANON_SHELL_LOCKED`           | Attempted to overwrite a locked Surface AppShell without human `kanon unlock`.                                     |
| `KANON_VERIFIER_NOT_INSTALLED` | `kanon verify` was invoked without optional `playwright-core` (or Chromium browser binary) installed.              |
| `KANON_UNSAFE_URL`             | `kanon verify` rejected a non-HTTP(S), cross-origin, or remote URL without `--allow-remote`.                       |
| `KANON_PATH_OUTSIDE_WORKSPACE` | Refused to read or write a path resolving outside the workspace boundary.                                          |
| `KANON_RUNTIME_ERROR`          | Unexpected filesystem or runtime error.                                                                            |

## Schema References

- `CheckReport` & `ErrorReport`: [docs/report-schema.json](report-schema.json)
- `.kanon/config.json`: [docs/config-schema.json](config-schema.json)
- `.kanon/canon.json`: [docs/canon-schema.json](canon-schema.json)
