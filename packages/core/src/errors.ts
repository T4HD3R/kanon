import { z } from "zod";
import { CHECK_REPORT_SCHEMA_VERSION } from "./paths.js";

export const KanonErrorCodeSchema = z.enum([
  "KANON_INVALID_CWD",
  "KANON_NO_SURFACE",
  "KANON_GIT_NOT_REPO",
  "KANON_GIT_BAD_REF",
  "KANON_CONFLICTING_FLAGS",
  "KANON_INVALID_CONFIG",
  "KANON_INVALID_BASELINE",
  "KANON_INVALID_CANON",
  "KANON_INVALID_LOCK",
  "KANON_SHELL_LOCKED",
  "KANON_VERIFIER_NOT_INSTALLED",
  "KANON_UNSAFE_URL",
  "KANON_PATH_OUTSIDE_WORKSPACE",
  "KANON_RUNTIME_ERROR",
]);
export type KanonErrorCode = z.infer<typeof KanonErrorCodeSchema>;

export class KanonError extends Error {
  readonly code: KanonErrorCode;
  readonly hint?: string;

  constructor(
    code: KanonErrorCode,
    message: string,
    options?: { hint?: string | undefined; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "KanonError";
    this.code = code;
    if (options?.hint !== undefined) {
      this.hint = options.hint;
    }
  }
}

export const ErrorReportSchema = z.object({
  schemaVersion: z.literal(CHECK_REPORT_SCHEMA_VERSION),
  error: z.object({
    code: KanonErrorCodeSchema,
    message: z.string().min(1),
    hint: z.string().min(1).optional(),
  }),
});
export type ErrorReport = z.infer<typeof ErrorReportSchema>;
