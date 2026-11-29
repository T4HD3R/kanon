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

const DIRECTIVE_BODY_REGEX =
  /^\s*(kanon-ignore-next-line|kanon-ignore)\s+([a-z0-9/,\s-]+?)\s+--\s+(\S[\s\S]*)$/i;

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

/**
 * Extracts comment bodies on a single line (block `/* ... *\/`, HTML `<!-- ... -->`, and `// ...`)
 * so directive parsing can never consume closing comment tokens or trailing code as a fake reason.
 */
function extractLineCommentBodies(lineText: string): string[] {
  const bodies: string[] = [];
  let masked = lineText;

  for (const match of lineText.matchAll(/\/\*([\s\S]*?)\*\//g)) {
    if (match[1] !== undefined) {
      bodies.push(match[1]);
    }
  }
  masked = masked.replace(/\/\*[\s\S]*?\*\//g, " ");

  for (const match of masked.matchAll(/<!--([\s\S]*?)-->/g)) {
    if (match[1] !== undefined) {
      bodies.push(match[1]);
    }
  }
  masked = masked.replace(/<!--[\s\S]*?-->/g, " ");

  // Match `//` line comment outside URLs (avoid matching `https://`)
  const lineComment = masked.match(/(?:^|[^:])\/\/(.*)$/);
  if (lineComment?.[1] !== undefined) {
    bodies.push(lineComment[1]);
  }

  return bodies;
}

/**
 * Parses reasoned inline suppression directives from JS/TS/JSX/CSS/Astro source text.
 */
export function parseInlineIgnores(source: string): InlineIgnoreMap {
  const ignores = new Map<number, Set<string>>();
  const lines = source.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx] ?? "";
    const commentBodies = extractLineCommentBodies(lineText);
    const currentLine = idx + 1;

    for (const body of commentBodies) {
      const match = body.trim().match(DIRECTIVE_BODY_REGEX);
      if (!match) {
        continue;
      }
      const directive = match[1]?.toLowerCase();
      const rawRules = match[2] ?? "";
      const reason = (match[3] ?? "").trim();
      if (!directive || reason.length === 0) {
        continue;
      }

      const targetLine = directive === "kanon-ignore-next-line" ? currentLine + 1 : currentLine;
      addSuppressedRules(ignores, targetLine, rawRules);
    }
  }

  return ignores;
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
