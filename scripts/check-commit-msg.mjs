import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ALLOWED_TYPES = [
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
];

const HEADER_REGEX = new RegExp(
  `^(${ALLOWED_TYPES.join("|")})(?:\\(([a-z0-9][a-z0-9._/-]*)\\))?!?: ([a-z0-9][\\x20-\\x7E]*)$`,
);

const MAX_HEADER_LENGTH = 72;

/**
 * Validates that a commit message or PR title follows English-only Conventional Commits.
 * @param {string} rawMessage
 * @returns {{ ok: boolean; errors: string[] }}
 */
export function validateCommitMessage(rawMessage) {
  const header = rawMessage
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));

  if (!header) {
    return { ok: false, errors: ["Commit message header cannot be empty."] };
  }

  if (
    header.startsWith("Merge ") ||
    header.startsWith("Revert ") ||
    header.startsWith("fixup! ") ||
    header.startsWith("squash! ")
  ) {
    return { ok: true, errors: [] };
  }

  const errors = [];

  // Enforce ASCII-only header to keep commit history English-only
  if (/[^\x20-\x7E]/.test(header)) {
    errors.push("Header must contain ASCII English characters only (no non-ASCII characters).");
  }

  if (header.length > MAX_HEADER_LENGTH) {
    errors.push(`Header length ${header.length} exceeds the ${MAX_HEADER_LENGTH}-character limit.`);
  }

  if (header.endsWith(".")) {
    errors.push("Header must not end with a trailing period.");
  }

  if (!HEADER_REGEX.test(header)) {
    errors.push(
      `Header must match "<type>(<optional-scope>): <lowercase english description>". Allowed types: ${ALLOWED_TYPES.join(", ")}.`,
    );
  }

  return { ok: errors.length === 0, errors };
}

function runCli(argv) {
  let message = "";

  if (argv[0] === "--text") {
    message = argv.slice(1).join(" ");
  } else if (argv[0]) {
    message = readFileSync(argv[0], "utf8");
  } else {
    console.error("Usage: node scripts/check-commit-msg.mjs <commit-msg-file> | --text <message>");
    process.exit(2);
  }

  const result = validateCommitMessage(message);
  if (!result.ok) {
    console.error("Invalid commit message or PR title:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    console.error("Example: feat(scanner): detect shadow css primitives");
    process.exit(1);
  }
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  runCli(process.argv.slice(2));
}
