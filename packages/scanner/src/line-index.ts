/**
 * Precomputes 0-based byte/char start offsets for every 1-based line in a source string.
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
 * Converts a 0-based character offset to a 1-based line number using binary search.
 */
export function offsetToLine(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const start = lineStarts[mid] ?? 0;
    if (start <= offset) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return Math.max(1, high + 1);
}

/**
 * Replaces CSS/JS comments with spaces while preserving every newline so offsets map to exact lines.
 */
export function stripCommentsPreservingLines(source: string, stripLineComments: boolean): string {
  let out = source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
  if (stripLineComments) {
    out = out.replace(/^\s*\/\/.*$/gm, (match) => match.replace(/[^\n]/g, " "));
  }
  return out;
}
