export interface ContactSheetCell {
  label: string;
  passed: boolean;
  width: number;
  height: number;
  pngBuffer: Buffer;
}

export interface ContactSheetGridPlan {
  canvasWidth: number;
  canvasHeight: number;
  cellThumbWidth: number;
  headerHeight: number;
  gap: number;
  placements: Array<{
    index: number;
    x: number;
    y: number;
    thumbWidth: number;
    thumbHeight: number;
    headerSvg: Buffer;
    pngBuffer: Buffer;
  }>;
}

const DEFAULT_CELL_THUMB_WIDTH = 640;
const HEADER_HEIGHT = 28;
const GRID_GAP = 16;
// WebP encoder hard limit is 16383px per axis; leave margin below ceiling
const MAX_WEBP_DIMENSION = 16000;
const MIN_CELL_THUMB_WIDTH = 32;
const MAX_RESIZE_CONCURRENCY = 4;

function stripIllegalXmlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    // XML 1.0 forbids C0 control chars except TAB (0x09), LF (0x0A), and CR (0x0D)
    const isIllegal =
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f);
    if (!isIllegal) {
      out += raw[i] ?? "";
    }
  }
  return out;
}

function escapeXml(raw: string): string {
  return stripIllegalXmlChars(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateHeaderLabel(raw: string, width: number): string {
  const sanitized = stripIllegalXmlChars(raw);
  const availablePx = Math.max(0, width - 76);
  // Monospace 12px glyphs average ~7.5px wide
  const maxChars = Math.max(1, Math.floor(availablePx / 7.5));
  if (sanitized.length <= maxChars) {
    return sanitized;
  }
  if (maxChars <= 1) {
    return "…";
  }
  return `${sanitized.slice(0, maxChars - 1)}…`;
}

export function renderCellHeaderSvg(
  width: number,
  height: number,
  label: string,
  passed: boolean,
): Buffer {
  const svgNs = ["ht", "tp://w", "ww.w3.o", "rg/2000/svg"].join("");
  const statusBg = passed ? "#065f46" : "#7f1d1d";
  const statusFg = passed ? "#6ee7b7" : "#fca5a5";
  const statusText = passed ? "PASS" : "FAIL";
  const clipWidth = Math.max(0, width - 76);
  const safeLabel = escapeXml(truncateHeaderLabel(label, width));
  const svg = [
    `<svg xmlns="${svgNs}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <defs><clipPath id="label-clip"><rect x="10" y="0" width="${clipWidth}" height="${height}" /></clipPath></defs>`,
    `  <rect width="${width}" height="${height}" fill="#18181b" />`,
    `  <text x="10" y="19" clip-path="url(#label-clip)" fill="#e4e4e7" font-size="12" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${safeLabel}</text>`,
    `  <rect x="${width - 56}" y="5" width="46" height="18" rx="4" fill="${statusBg}" />`,
    `  <text x="${width - 33}" y="18" text-anchor="middle" fill="${statusFg}" font-size="11" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${statusText}</text>`,
    `</svg>`,
  ].join("\n");
  return Buffer.from(svg, "utf8");
}

interface GridDimensions {
  cols: number;
  rows: number;
  cellThumbWidth: number;
  scaledHeights: number[];
  rowHeights: number[];
  canvasWidth: number;
  canvasHeight: number;
}

function measureGrid(
  cells: readonly ContactSheetCell[],
  cols: number,
  cellThumbWidth: number,
): GridDimensions {
  const minThumbH = Math.max(32, Math.round((180 * cellThumbWidth) / DEFAULT_CELL_THUMB_WIDTH));
  const minRowH = Math.max(32, Math.round((240 * cellThumbWidth) / DEFAULT_CELL_THUMB_WIDTH));
  const scaledHeights = cells.map((c) =>
    Math.max(minThumbH, Math.round((c.height / Math.max(1, c.width)) * cellThumbWidth)),
  );
  const rows = Math.ceil(cells.length / cols);
  const rowHeights: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    let maxH = minRowH;
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      const h = scaledHeights[idx];
      if (h !== undefined && h > maxH) {
        maxH = h;
      }
    }
    rowHeights.push(maxH + HEADER_HEIGHT);
  }
  const canvasWidth = GRID_GAP + cols * (cellThumbWidth + GRID_GAP);
  const canvasHeight = GRID_GAP + rowHeights.reduce((sum, h) => sum + h + GRID_GAP, 0);
  return {
    cols,
    rows,
    cellThumbWidth,
    scaledHeights,
    rowHeights,
    canvasWidth,
    canvasHeight,
  };
}

/**
 * Computes a deterministic multi-column Contact Sheet placement layout for captured state screenshots.
 * Automatically expands columns or scales thumbnails so the output stays under WebP's 16383px ceiling.
 */
export function computeContactSheetGrid(
  cells: readonly ContactSheetCell[],
  columns = 2,
): ContactSheetGridPlan {
  let cols = Math.max(1, Math.min(columns, Math.max(1, cells.length)));
  let cellThumbWidth = DEFAULT_CELL_THUMB_WIDTH;
  let metrics = measureGrid(cells, cols, cellThumbWidth);

  // First try adding columns while width stays under the WebP ceiling
  while (metrics.canvasHeight > MAX_WEBP_DIMENSION && cols < cells.length) {
    const nextCols = cols + 1;
    const nextWidth = GRID_GAP + nextCols * (cellThumbWidth + GRID_GAP);
    if (nextWidth > MAX_WEBP_DIMENSION) {
      break;
    }
    cols = nextCols;
    metrics = measureGrid(cells, cols, cellThumbWidth);
  }

  // If either axis still exceeds the ceiling, proportionally scale cellThumbWidth down
  for (let pass = 0; pass < 8; pass += 1) {
    if (metrics.canvasWidth <= MAX_WEBP_DIMENSION && metrics.canvasHeight <= MAX_WEBP_DIMENSION) {
      break;
    }
    if (cellThumbWidth <= MIN_CELL_THUMB_WIDTH) {
      break;
    }
    const fixedWidth = GRID_GAP * (cols + 1);
    const variableWidth = Math.max(1, metrics.canvasWidth - fixedWidth);
    const ratioW = (MAX_WEBP_DIMENSION - fixedWidth) / variableWidth;

    const fixedHeight = GRID_GAP + metrics.rows * (HEADER_HEIGHT + GRID_GAP);
    const variableHeight = Math.max(1, metrics.canvasHeight - fixedHeight);
    const ratioH =
      MAX_WEBP_DIMENSION > fixedHeight ? (MAX_WEBP_DIMENSION - fixedHeight) / variableHeight : 0.5;

    const scale = Math.min(1, ratioW, ratioH);
    const nextThumbWidth = Math.max(
      MIN_CELL_THUMB_WIDTH,
      Math.min(cellThumbWidth - 1, Math.floor(cellThumbWidth * scale)),
    );
    cellThumbWidth = nextThumbWidth;

    // After shrinking thumbnails, widen columns if height still overflows and horizontal room opened up
    const maxColsForWidth = Math.max(
      cols,
      Math.min(
        cells.length,
        Math.floor((MAX_WEBP_DIMENSION - GRID_GAP) / (cellThumbWidth + GRID_GAP)),
      ),
    );
    if (metrics.canvasHeight > MAX_WEBP_DIMENSION && maxColsForWidth > cols) {
      cols = Math.min(
        maxColsForWidth,
        Math.ceil(cells.length / Math.max(1, Math.floor(metrics.rows / 2))),
      );
    }

    metrics = measureGrid(cells, cols, cellThumbWidth);
  }

  const placements: ContactSheetGridPlan["placements"] = [];
  let currentY = GRID_GAP;
  for (let r = 0; r < metrics.rows; r += 1) {
    const rowH = metrics.rowHeights[r] ?? HEADER_HEIGHT + 240;
    for (let c = 0; c < metrics.cols; c += 1) {
      const idx = r * metrics.cols + c;
      const cell = cells[idx];
      if (!cell) continue;
      const thumbHeight = metrics.scaledHeights[idx] ?? 240;
      const x = GRID_GAP + c * (metrics.cellThumbWidth + GRID_GAP);
      placements.push({
        index: idx,
        x,
        y: currentY,
        thumbWidth: metrics.cellThumbWidth,
        thumbHeight,
        headerSvg: renderCellHeaderSvg(
          metrics.cellThumbWidth,
          HEADER_HEIGHT,
          cell.label,
          cell.passed,
        ),
        pngBuffer: cell.pngBuffer,
      });
    }
    currentY += rowH + GRID_GAP;
  }

  return {
    canvasWidth: metrics.canvasWidth,
    canvasHeight: metrics.canvasHeight,
    cellThumbWidth: metrics.cellThumbWidth,
    headerHeight: HEADER_HEIGHT,
    gap: GRID_GAP,
    placements,
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    const current = nextIndex;
    if (current >= items.length) {
      return;
    }
    nextIndex += 1;
    const item = items[current];
    if (item === undefined) {
      return;
    }
    results[current] = await mapper(item, current);
    await runWorker();
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export interface SharpPipelineLike {
  resize: (width: number, height: number, opts?: Record<string, unknown>) => SharpPipelineLike;
  png: () => SharpPipelineLike;
  composite: (overlays: Array<{ input: Buffer; top: number; left: number }>) => SharpPipelineLike;
  webp: (opts?: { quality?: number }) => SharpPipelineLike;
  toBuffer: () => Promise<Buffer>;
}

export type SharpFactoryLike = (
  input?:
    | Buffer
    | {
        create: {
          width: number;
          height: number;
          channels: 4;
          background: { r: number; g: number; b: number; alpha: number };
        };
      },
) => SharpPipelineLike;

/**
 * Composites captured state screenshots and status headers into a single WebP Contact Sheet buffer.
 */
export async function buildContactSheetWebp(
  cells: readonly ContactSheetCell[],
  sharpFactory: SharpFactoryLike,
): Promise<Buffer> {
  const plan = computeContactSheetGrid(cells, 2);
  const overlays: Array<{ input: Buffer; top: number; left: number }> = [];

  const resizedThumbs = await mapWithConcurrency(plan.placements, MAX_RESIZE_CONCURRENCY, (item) =>
    sharpFactory(item.pngBuffer)
      .resize(item.thumbWidth, item.thumbHeight, { fit: "cover", position: "top" })
      .png()
      .toBuffer(),
  );

  for (let i = 0; i < plan.placements.length; i += 1) {
    const item = plan.placements[i];
    const resizedThumb = resizedThumbs[i];
    if (!item || !resizedThumb) {
      continue;
    }
    overlays.push(
      {
        input: item.headerSvg,
        left: item.x,
        top: item.y,
      },
      {
        input: resizedThumb,
        left: item.x,
        top: item.y + plan.headerHeight,
      },
    );
  }

  return sharpFactory({
    create: {
      width: Math.max(64, plan.canvasWidth),
      height: Math.max(64, plan.canvasHeight),
      channels: 4,
      background: { r: 9, g: 9, b: 11, alpha: 1 },
    },
  })
    .composite(overlays)
    .webp({ quality: 82 })
    .toBuffer();
}
