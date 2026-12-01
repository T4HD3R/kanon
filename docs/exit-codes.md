# Kanon Exit Codes & Error Contract

Kanon CLI commands follow a strict 3-way exit code contract so CI pipelines and AI coding agents can reliably distinguish a clean pass, a design-system gate failure, and a usage or runtime error.

## Exit Codes

| Exit Code | Meaning                            | Typical Causes                                                                                                                                                                                                                                                                                                                            |
| :-------: | :--------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  **`0`**  | **Pass**                           | No blocking findings (`errors === 0`, and no blocking regressions when `--fail-on-regression` is active). `warn` and `advisory` diagnostics still exit `0` by default.                                                                                                                                                                    |
|  **`1`**  | **Gate Failure / Not Found**       | One or more `error`-tier diagnostics (`kanon/token-drift`, `kanon/undefined-token`, `kanon/undefined-utility`, `kanon/missing-css-entry`, `kanon/broken-asset`), any baseline regression when `--fail-on-regression` (or `failOn: ["error", "regression"]`) is enabled, or `kanon inspect <target>` found no matching primitive or token. |
|  **`2`**  | **Usage / Config / Runtime Error** | Nonexistent `--cwd`, empty directory with no scannable UI surface (unless `--allow-empty`), `--changed` outside Git or with an unknown ref, conflicting flags (e.g. `--json --sarif`, `--changed --update-baseline`), invalid `.kanon/config.json` or `.kanon/baseline.json`, or unexpected runtime error.                                |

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

| Code                      | Meaning                                                                                                                                    |
| :------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------- |
| `KANON_INVALID_CWD`       | `--cwd` path does not exist or is not a directory.                                                                                         |
| `KANON_NO_SURFACE`        | Scanned directory has `0` source files, no CSS entry, and `0` UI primitives (pass `--allow-empty` if intentional).                         |
| `KANON_GIT_NOT_REPO`      | `--changed` was invoked outside a Git repository.                                                                                          |
| `KANON_GIT_BAD_REF`       | `--changed <ref>` could not resolve `<ref>` as a Git commit.                                                                               |
| `KANON_CONFLICTING_FLAGS` | Incompatible CLI options were passed together (e.g. `--json --sarif` or `--changed --update-baseline`) or an unknown CLI option was given. |
| `KANON_INVALID_CONFIG`    | `.kanon/config.json`, `components.json`, or `tsconfig.json` failed JSON/schema parsing.                                                    |
| `KANON_INVALID_BASELINE`  | `.kanon/baseline.json` failed JSON/schema parsing.                                                                                         |
| `KANON_RUNTIME_ERROR`     | Unexpected filesystem or runtime error.                                                                                                    |

## Schema Reference

Both `CheckReport` (exit `0`/`1`) and `ErrorReport` (exit `2`) conform to [docs/report-schema.json](report-schema.json).
