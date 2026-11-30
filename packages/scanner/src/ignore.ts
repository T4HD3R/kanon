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

interface InvalidIgnoreDirective {
  line: number;
  column: number;
  endColumn: number;
  directive: string;
  reason: "missing-reason";
}

export interface ParsedInlineIgnores {
  ignores: InlineIgnoreMap;
  invalid: InvalidIgnoreDirective[];
}

const DIRECTIVE_BODY_REGEX =
  /^\s*(kanon-ignore-next-line|kanon-ignore)\s+([a-z0-9/,\s-]+?)\s+--\s+(\S[\s\S]*)$/i;
const DIRECTIVE_PREFIX_REGEX = /^\s*(kanon-ignore-next-line|kanon-ignore)\b/i;

function addSuppressedRules(map: Map<number, Set<string>>, line: number, rawRules: string): void {
  const rules = rawRules
    .split(/[\s,]+/)
    .map((r) => r.trim())
    .filter((r) => /^kanon\/[a-z0-9-]+$/i.test(r));
  if (rules.length === 0) {
    return;
  }
  const existing = map.get(line) ?? new Set<string>();
  for (const rule of rules) {
    existing.add(rule.toLowerCase());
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
 * Parses reasoned inline suppression directives and also reports malformed directives
 * (such as those missing `-- <reason>`) so agents receive actionable diagnostics.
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
      const match = trimmed.match(DIRECTIVE_BODY_REGEX);
      if (match) {
        const directive = match[1]?.toLowerCase();
        const rawRules = match[2] ?? "";
        const reason = (match[3] ?? "").trim();
        if (directive && reason.length > 0) {
          const targetLine = directive === "kanon-ignore-next-line" ? currentLine + 1 : currentLine;
          addSuppressedRules(ignores, targetLine, rawRules);
          continue;
        }
      }

      if (DIRECTIVE_PREFIX_REGEX.test(trimmed)) {
        invalid.push({
          line: currentLine,
          column: body.column,
          endColumn: Math.max(body.column + 1, body.endColumn),
          directive: trimmed,
          reason: "missing-reason",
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
