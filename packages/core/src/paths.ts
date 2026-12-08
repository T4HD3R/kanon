export const KANON_DIR = ".kanon" as const;
export const CHECK_REPORT_SCHEMA_VERSION = 1 as const;
export const CANON_MANIFEST_SCHEMA_VERSION = 1 as const;
export const SHELL_LOCK_SCHEMA_VERSION = 1 as const;
export const AUTOPSY_SCHEMA_VERSION = 1 as const;

export const KANON_SCHEMA_ID_PREFIX = [
  "https:",
  "",
  "github.com",
  "T4HD3R",
  "kanon",
  "blob",
  "main",
  "docs",
].join("/");

export const KANON_PATHS = {
  dir: KANON_DIR,
  config: `${KANON_DIR}/config.json`,
  canon: `${KANON_DIR}/canon.json`,
  lock: `${KANON_DIR}/lock.json`,
  baseline: `${KANON_DIR}/baseline.json`,
  specsDir: `${KANON_DIR}/specs`,
  assets: `${KANON_DIR}/assets.json`,
  cacheDir: `${KANON_DIR}/.cache`,
  blueprint: `${KANON_DIR}/.cache/blueprint.md`,
  inventory: `${KANON_DIR}/.cache/inventory.json`,
  context: `${KANON_DIR}/.cache/context.md`,
  reportHtml: `${KANON_DIR}/.cache/report.html`,
  verifyDir: `${KANON_DIR}/.cache/verify`,
} as const;
