import { offsetToPosition } from "./line-index.js";

/**
 * Line-indexed inline suppression map: 1-based target line -> suppressed rule IDs.
 *
 * Supported directives (non-empty reason after `--` is strictly required):
 * - `// kanon-ignore-next-line kanon/shadow-ui -- custom hit target`
 * - `/* kanon-ignore-next-line kanon/shadow-ui -- intentional wrapper *\/`
 * - `{/* kanon-ignore-next-line kanon/shadow-ui -- JSX comment *\/}`
 * - `<!-- kanon-ignore-next-line kanon/shadow-ui -- Astro HTML comment -->`
 * - `// kanon-ignore kanon/undefined-token -- runtime host variable`
 * - `/* kanon-ignore kanon/undefined-token -- runtime host variable *\/`
 */
export type InlineIgnoreMap = ReadonlyMap<number, ReadonlySet<string>>;

type InvalidIgnoreReason = "missing-reason" | "missing-rule";

interface InvalidIgnoreDirective {
  line: number;
  column: number;
  endColumn: number;
  directive: string;
  reason: InvalidIgnoreReason;
}

export interface ParsedInlineIgnores {
  ignores: InlineIgnoreMap;
  invalid: InvalidIgnoreDirective[];
}

export interface SourceCommentSpan {
  value: string;
  start: number;
  end: number;
}

const DIRECTIVE_HEAD_REGEX = /^(kanon-ignore-next-line|kanon-ignore)(?=$|[\s:,])/i;

type ParsedDirectiveOutcome =
  | { ok: true; directive: "kanon-ignore-next-line" | "kanon-ignore"; rules: string[] }
  | { ok: false; reason: InvalidIgnoreReason };

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v";
}

/**
 * Finds the first standalone `--` separator (bounded by whitespace or start/end) in O(n) time,
 * avoiding any backtracking regex on arbitrary comment lengths.
 */
function findReasonSeparatorIndex(rest: string): number {
  let cursor = 0;
  while (cursor < rest.length) {
    const idx = rest.indexOf("--", cursor);
    if (idx === -1) {
      return -1;
    }
    const prevOk = idx === 0 || isWhitespaceChar(rest[idx - 1]);
    const nextOk = idx + 2 === rest.length || isWhitespaceChar(rest[idx + 2]);
    if (prevOk && nextOk) {
      return idx;
    }
    cursor = idx + 2;
  }
  return -1;
}

function parseDirectiveText(trimmed: string): ParsedDirectiveOutcome | undefined {
  const head = DIRECTIVE_HEAD_REGEX.exec(trimmed);
  if (!head?.[1]) {
    return undefined;
  }
  const directive = head[1].toLowerCase() as "kanon-ignore-next-line" | "kanon-ignore";
  const rest = trimmed.slice(head[0].length);
  const sepIdx = findReasonSeparatorIndex(rest);
  if (sepIdx === -1) {
    return { ok: false, reason: "missing-reason" };
  }
  const rawRules = rest.slice(0, sepIdx).trim();
  const reason = rest.slice(sepIdx + 2).trim();
  if (reason.length === 0) {
    return { ok: false, reason: "missing-reason" };
  }
  const rules = rawRules
    .split(/[\s,]+/)
    .map((r) => r.trim())
    .filter((r) => /^kanon\/[a-z0-9-]+$/i.test(r))
    .map((r) => r.toLowerCase());
  if (rules.length === 0) {
    return { ok: false, reason: "missing-rule" };
  }
  return { ok: true, directive, rules };
}

function addRuleIds(map: Map<number, Set<string>>, line: number, rules: readonly string[]): void {
  if (rules.length === 0) {
    return;
  }
  const existing = map.get(line) ?? new Set<string>();
  for (const rule of rules) {
    existing.add(rule);
  }
  map.set(line, existing);
}

interface CommentBody {
  text: string;
  column: number;
  endColumn: number;
}

function extractLineCommentBodies(lineText: string): CommentBody[] {
  const bodies: CommentBody[] = [];
  let masked = lineText;

  for (const match of lineText.matchAll(/\/\*([\s\S]*?)\*\//g)) {
    if (match[1] !== undefined) {
      const idx = match.index ?? 0;
      bodies.push({
        text: match[1],
        column: idx + 1,
        endColumn: idx + match[0].length + 1,
      });
    }
  }
  masked = masked.replace(/\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length));

  for (const match of masked.matchAll(/<!--([\s\S]*?)-->/g)) {
    if (match[1] !== undefined) {
      const idx = match.index ?? 0;
      bodies.push({
        text: match[1],
        column: idx + 1,
        endColumn: idx + match[0].length + 1,
      });
    }
  }
  masked = masked.replace(/<!--([\s\S]*?)-->/g, (m) => " ".repeat(m.length));

  const lineComment = /(?:^|[^:])\/\/(.*)$/.exec(masked);
  if (lineComment?.[1] !== undefined) {
    const slashIdx = masked.indexOf("//", lineComment.index);
    const col = slashIdx >= 0 ? slashIdx + 1 : lineComment.index + 1;
    bodies.push({
      text: lineComment[1],
      column: col,
      endColumn: lineText.length + 1,
    });
  }

  return bodies;
}

/**
 * Parses inline suppression directives exclusively from verified AST or CSS comment spans
 * so string literals mentioning `kanon-ignore` never trigger false suppressions or warnings.
 */
export function parseInlineIgnoresFromComments(
  lineStarts: readonly number[],
  comments: readonly SourceCommentSpan[],
): ParsedInlineIgnores {
  const ignores = new Map<number, Set<string>>();
  const invalid: InvalidIgnoreDirective[] = [];

  for (const comment of comments) {
    const startPos = offsetToPosition(lineStarts, comment.start);
    const endPos = offsetToPosition(lineStarts, Math.max(comment.start, comment.end));
    const lines = comment.value.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i] ?? "";
      // Strip optional JSDoc / block-comment leading `*` decorations on continuation lines
      const cleaned = i > 0 ? rawLine.replace(/^\s*\*+\s?/, "") : rawLine;
      const trimmed = cleaned.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const outcome = parseDirectiveText(trimmed);
      if (!outcome) {
        continue;
      }

      const directiveLine = startPos.line + i;
      if (outcome.ok) {
        const targetLine =
          outcome.directive === "kanon-ignore-next-line" ? endPos.line + 1 : directiveLine;
        addRuleIds(ignores, targetLine, outcome.rules);
      } else {
        const col = i === 0 ? startPos.column : Math.max(1, rawLine.search(/\S/) + 1);
        const endCol = i === 0 && lines.length === 1 ? endPos.column : col + trimmed.length;
        invalid.push({
          line: directiveLine,
          column: col,
          endColumn: Math.max(col + 1, endCol),
          directive: trimmed,
          reason: outcome.reason,
        });
      }
    }
  }

  return { ignores, invalid };
}

/**
 * Extracts real CSS `/* ... *\/` comment spans in a string-aware pass and parses kanon-ignore directives.
 */
export function parseCssInlineIgnores(
  cssText: string,
  lineStarts: readonly number[],
): ParsedInlineIgnores {
  const comments: SourceCommentSpan[] = [];
  let i = 0;
  const len = cssText.length;
  let quote: '"' | "'" | undefined;

  while (i < len) {
    const ch = cssText[i] ?? "";
    const next = cssText[i + 1] ?? "";

    if (quote !== undefined) {
      if (ch === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === quote || ch === "\n" || ch === "\r") {
        quote = undefined;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      const valueStart = i;
      while (i < len && !(cssText[i] === "*" && cssText[i + 1] === "/")) {
        i += 1;
      }
      const valueEnd = i;
      if (i + 1 < len) {
        i += 2;
      }
      comments.push({
        value: cssText.slice(valueStart, valueEnd),
        start,
        end: i,
      });
      continue;
    }

    i += 1;
  }

  return parseInlineIgnoresFromComments(lineStarts, comments);
}

/**
 * Parses reasoned inline suppression directives from line-oriented text (e.g. Astro HTML markup)
 * and reports malformed directives without backtracking.
 */
export function parseInlineIgnoresDetailed(source: string): ParsedInlineIgnores {
  const ignores = new Map<number, Set<string>>();
  const invalid: InvalidIgnoreDirective[] = [];
  const lines = source.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx] ?? "";
    const commentBodies = extractLineCommentBodies(lineText);
    const currentLine = idx + 1;

    for (const body of commentBodies) {
      const trimmed = body.text.trim();
      const outcome = parseDirectiveText(trimmed);
      if (!outcome) {
        continue;
      }
      if (outcome.ok) {
        const targetLine =
          outcome.directive === "kanon-ignore-next-line" ? currentLine + 1 : currentLine;
        addRuleIds(ignores, targetLine, outcome.rules);
      } else {
        invalid.push({
          line: currentLine,
          column: body.column,
          endColumn: Math.max(body.column + 1, body.endColumn),
          directive: trimmed,
          reason: outcome.reason,
        });
      }
    }
  }

  return { ignores, invalid };
}

/**
 * Checks whether a specific rule is suppressed at the given 1-based line.
 */
export function isRuleIgnoredAtLine(
  ignores: InlineIgnoreMap | undefined,
  line: number,
  ruleId: string,
): boolean {
  if (!ignores) {
    return false;
  }
  const rules = ignores.get(line);
  return rules ? rules.has(ruleId.toLowerCase()) : false;
}
