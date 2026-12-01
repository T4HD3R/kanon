import type { SourceLocation } from "@kanon-ui/core";

/**
 * Precomputes 0-based UTF-16 char start offsets for every 1-based line in a source string.
 * Matches both JS string/regex `match.index` and `oxc-parser` JS-binding AST spans.
 */
export function buildLineIndex(source: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * Converts a 0-based offset to a 1-based line number using binary search.
 */
export function offsetToLine(lineStarts: readonly number[], offset: number): number {
  return offsetToPosition(lineStarts, offset).line;
}

/**
 * Converts a 0-based UTF-16 offset to 1-based `{ line, column }` coordinates.
 */
export function offsetToPosition(
  lineStarts: readonly number[],
  offset: number,
): { line: number; column: number } {
  const clamped = Math.max(0, offset);
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const start = lineStarts[mid] ?? 0;
    if (start <= clamped) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  const lineIdx = Math.max(0, high);
  const lineStart = lineStarts[lineIdx] ?? 0;
  return {
    line: lineIdx + 1,
    column: Math.max(1, clamped - lineStart + 1),
  };
}

/**
 * Builds a 1-based SourceLocation (with column and optional endLine/endColumn) from offsets.
 */
export function spanToLocation(
  file: string,
  lineStarts: readonly number[],
  startOffset: number,
  endOffset?: number,
): SourceLocation {
  const start = offsetToPosition(lineStarts, startOffset);
  if (endOffset !== undefined && endOffset > startOffset) {
    const end = offsetToPosition(lineStarts, endOffset);
    return {
      file,
      line: start.line,
      column: start.column,
      endLine: end.line,
      endColumn: end.column,
    };
  }
  return {
    file,
    line: start.line,
    column: start.column,
  };
}

/**
 * Masks exact `{ start, end }` UTF-16 spans (e.g. `oxc-parser` `parsed.comments`) with spaces
 * while preserving every `\r`/`\n` newline and exact UTF-16 string length (including astral
 * surrogate pairs such as emojis) so regex offsets map 1-to-1 to exact lines and columns.
 */
export function maskSpansPreservingLines(
  source: string,
  spans: ReadonlyArray<{ start: number; end: number }>,
): string {
  if (spans.length === 0) {
    return source;
  }
  const len = source.length;
  const clamped: Array<{ start: number; end: number }> = [];
  for (const span of spans) {
    const start = Math.max(0, Math.min(len, span.start));
    const end = Math.max(start, Math.min(len, span.end));
    if (end > start) {
      clamped.push({ start, end });
    }
  }
  if (clamped.length === 0) {
    return source;
  }

  clamped.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const cur of clamped) {
    const prev = merged[merged.length - 1];
    if (prev && cur.start <= prev.end) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push({ ...cur });
    }
  }

  const parts: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor) {
      parts.push(source.slice(cursor, span.start));
    }
    // Without the `/u` flag, `/[^\r\n]/g` replaces each UTF-16 code unit with one space,
    // keeping surrogate-pair lengths and all downstream UTF-16 offsets strictly identical.
    parts.push(source.slice(span.start, span.end).replace(/[^\r\n]/g, " "));
    cursor = span.end;
  }
  if (cursor < len) {
    parts.push(source.slice(cursor));
  }
  return parts.join("");
}

/**
 * Replaces CSS/JS comments with spaces while preserving every `\r`/`\n` newline so offsets
 * map 1-to-1 to exact lines. String- and template-literal-aware so literals like `"https://..."`
 * or `["a/*", "*\/b"]` are never mutated, while trailing `//` comments are cleanly stripped.
 */
export function stripCommentsPreservingLines(source: string, stripLineComments: boolean): string {
  const chars: string[] = [];
  let i = 0;
  const len = source.length;

  let quote: '"' | "'" | undefined;
  // Stack of open template-literal `${ ... }` brace depths; when > 0 we are inside an expression
  // within a template literal and resume scanning template text once depth hits 0 on `}`.
  const templateBraceStack: number[] = [];
  let inTemplateText = false;

  while (i < len) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    if (quote !== undefined) {
      chars[i] = ch;
      if (ch === "\\" && i + 1 < len) {
        chars[i + 1] = next;
        i += 2;
        continue;
      }
      // Single/double-quoted JS & CSS strings cannot span unescaped newlines;
      // resetting on `\n`/`\r` also prevents apostrophes in markup from inverting quote state.
      if (ch === quote || ch === "\n" || ch === "\r") {
        quote = undefined;
      }
      i += 1;
      continue;
    }

    if (inTemplateText) {
      chars[i] = ch;
      if (ch === "\\" && i + 1 < len) {
        chars[i + 1] = next;
        i += 2;
        continue;
      }
      if (ch === "`") {
        inTemplateText = false;
        i += 1;
        continue;
      }
      if (ch === "$" && next === "{") {
        chars[i + 1] = next;
        inTemplateText = false;
        templateBraceStack.push(1);
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    // Block comment `/* ... */`
    if (ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < len) {
        const c = source[i] ?? "";
        const n = source[i + 1] ?? "";
        if (c === "*" && n === "/") {
          chars[i] = " ";
          chars[i + 1] = " ";
          i += 2;
          break;
        }
        chars[i] = c === "\n" || c === "\r" ? c : " ";
        i += 1;
      }
      continue;
    }

    // Single-line comment `// ...` (JS/TS only; CSS passes stripLineComments=false)
    if (stripLineComments && ch === "/" && next === "/") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < len) {
        const c = source[i] ?? "";
        if (c === "\n" || c === "\r") {
          chars[i] = c;
          i += 1;
          break;
        }
        chars[i] = " ";
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      chars[i] = ch;
      i += 1;
      continue;
    }

    if (stripLineComments && ch === "`") {
      inTemplateText = true;
      chars[i] = ch;
      i += 1;
      continue;
    }

    if (templateBraceStack.length > 0) {
      if (ch === "{") {
        const top = templateBraceStack[templateBraceStack.length - 1] ?? 1;
        templateBraceStack[templateBraceStack.length - 1] = top + 1;
      } else if (ch === "}") {
        const top = (templateBraceStack[templateBraceStack.length - 1] ?? 1) - 1;
        if (top <= 0) {
          templateBraceStack.pop();
          inTemplateText = true;
        } else {
          templateBraceStack[templateBraceStack.length - 1] = top;
        }
      }
    }

    chars[i] = ch;
    i += 1;
  }

  return chars.join("");
}
