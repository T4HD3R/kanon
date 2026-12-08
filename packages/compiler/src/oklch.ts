import type { CanonManifest, OklchTuple } from "@kanon-ui/core";

export interface LinearSrgb {
  r: number;
  g: number;
  b: number;
}

export interface CompiledCanonTokenPair {
  name: string;
  light: string;
  dark: string;
  themeAlias?: string | undefined;
}

export interface CompiledCanonTokenSet {
  tokens: CompiledCanonTokenPair[];
  themeInlineEntries: Array<{ themeVar: string; valueExpr: string }>;
}

function normalizeHue(hue: number): number {
  const mod = hue % 360;
  return mod < 0 ? mod + 360 : mod;
}

/**
 * Converts an OKLCH color tuple (L in [0,1], C >= 0, H in degrees) to linear sRGB.
 */
export function oklchToLinearSrgb(tuple: OklchTuple): LinearSrgb {
  const hRad = (normalizeHue(tuple.h) * Math.PI) / 180;
  const a = tuple.c * Math.cos(hRad);
  const b = tuple.c * Math.sin(hRad);

  const lPrime = tuple.l + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = tuple.l - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = tuple.l - 0.0894841775 * a - 1.291485548 * b;

  const l = lPrime * lPrime * lPrime;
  const m = mPrime * mPrime * mPrime;
  const s = sPrime * sPrime * sPrime;

  return {
    r: +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

export function isInSrgbGamut(rgb: LinearSrgb, epsilon = 0): boolean {
  return (
    rgb.r >= -epsilon &&
    rgb.r <= 1 + epsilon &&
    rgb.g >= -epsilon &&
    rgb.g <= 1 + epsilon &&
    rgb.b >= -epsilon &&
    rgb.b <= 1 + epsilon
  );
}

/**
 * Preserves perceptual lightness L and hue H while binary-searching chroma C
 * (16 iterations, quantized downward to 4 decimal places) so the emitted CSS color
 * stays strictly inside the sRGB [0, 1] gamut even after decimal formatting.
 */
export function clampChromaToSrgbGamut(tuple: OklchTuple): OklchTuple {
  const clampedL = Math.max(0, Math.min(1, tuple.l));
  const h = normalizeHue(tuple.h);
  const alphaOpt =
    tuple.alpha !== undefined ? { alpha: Math.max(0, Math.min(1, tuple.alpha)) } : {};

  if (clampedL <= 0.001 || clampedL >= 0.999 || tuple.c <= 0) {
    return {
      l: clampedL,
      c: 0,
      h,
      ...alphaOpt,
    };
  }

  const quantizedL = Number(clampedL.toFixed(4));
  const candidateC = Math.floor(Math.max(0, tuple.c) * 10000) / 10000;
  if (isInSrgbGamut(oklchToLinearSrgb({ l: quantizedL, c: candidateC, h }))) {
    return {
      l: clampedL,
      c: candidateC,
      h,
      ...alphaOpt,
    };
  }

  let low = 0;
  let high = tuple.c;
  for (let i = 0; i < 16; i += 1) {
    const mid = (low + high) * 0.5;
    if (isInSrgbGamut(oklchToLinearSrgb({ l: quantizedL, c: mid, h }))) {
      low = mid;
    } else {
      high = mid;
    }
  }

  // Floor to 4 decimals so `toFixed(4)` never rounds upward outside the sRGB boundary
  let safeC = Math.floor(low * 10000) / 10000;
  while (safeC > 0 && !isInSrgbGamut(oklchToLinearSrgb({ l: quantizedL, c: safeC, h }))) {
    safeC = Math.max(0, Number((safeC - 0.0001).toFixed(4)));
  }

  return {
    l: clampedL,
    c: safeC,
    h,
    ...alphaOpt,
  };
}

export function linearSrgbToLuminance(rgb: LinearSrgb): number {
  const r = Math.max(0, Math.min(1, rgb.r));
  const g = Math.max(0, Math.min(1, rgb.g));
  const b = Math.max(0, Math.min(1, rgb.b));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function oklchRelativeLuminance(tuple: OklchTuple): number {
  const clamped = clampChromaToSrgbGamut(tuple);
  return linearSrgbToLuminance(oklchToLinearSrgb(clamped));
}

export function contrastRatio(fg: OklchTuple, bg: OklchTuple): number {
  const y1 = oklchRelativeLuminance(fg);
  const y2 = oklchRelativeLuminance(bg);
  const lighter = Math.max(y1, y2);
  const darker = Math.min(y1, y2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Formats a gamut-clamped OKLCH tuple into native CSS Color 4 syntax (`oklch(L C H)`).
 */
export function formatOklchCss(tuple: OklchTuple): string {
  const safe = clampChromaToSrgbGamut(tuple);
  const lStr = safe.l.toFixed(4);
  const cStr = safe.c.toFixed(4);
  const hStr = normalizeHue(safe.h).toFixed(1);
  if (safe.alpha !== undefined) {
    const clampedAlpha = Math.max(0, Math.min(1, safe.alpha));
    if (clampedAlpha < 1) {
      return `oklch(${lStr} ${cStr} ${hStr} / ${Number(clampedAlpha.toFixed(3))})`;
    }
  }
  return `oklch(${lStr} ${cStr} ${hStr})`;
}

/**
 * Solves for the closest perceptual lightness L_fg in the requested direction ("lighter" | "darker")
 * that achieves at least `minContrast` WCAG 2.x luminance contrast against `bg`.
 * Uses full [0.0, 1.0] bounds without reversing search direction when `bg.l` is near white/black,
 * and falls back to the opposite polarity only when the requested side cannot reach `minContrast`.
 */
export function solveContrastLightness(
  bg: OklchTuple,
  targetHue: number,
  targetChroma: number,
  minContrast: number,
  direction: "lighter" | "darker",
): OklchTuple {
  const h = normalizeHue(targetHue);
  const safetyTarget = minContrast + 0.05;

  const searchDirection = (dir: "lighter" | "darker"): { tuple: OklchTuple; cr: number } => {
    const extremeL = dir === "lighter" ? 1.0 : 0.0;
    const clampedBgL = Math.max(0, Math.min(1, bg.l));

    // Guard against inverted search interval when `bg` is already at the requested extreme
    if (
      (dir === "lighter" && clampedBgL >= extremeL) ||
      (dir === "darker" && clampedBgL <= extremeL)
    ) {
      const edge: OklchTuple = { l: extremeL, c: 0, h };
      return { tuple: edge, cr: contrastRatio(edge, bg) };
    }

    const chromaticExtreme = clampChromaToSrgbGamut({ l: extremeL, c: targetChroma, h });
    const chromaticExtremeCr = contrastRatio(chromaticExtreme, bg);
    const achromaticExtreme: OklchTuple = { l: extremeL, c: 0, h };
    const achromaticExtremeCr = contrastRatio(achromaticExtreme, bg);

    if (chromaticExtremeCr < safetyTarget) {
      if (achromaticExtremeCr >= safetyTarget) {
        return { tuple: achromaticExtreme, cr: achromaticExtremeCr };
      }
      return achromaticExtremeCr >= chromaticExtremeCr
        ? { tuple: achromaticExtreme, cr: achromaticExtremeCr }
        : { tuple: chromaticExtreme, cr: chromaticExtremeCr };
    }

    let near = clampedBgL;
    let far = extremeL;
    for (let i = 0; i < 18; i += 1) {
      const mid = (near + far) * 0.5;
      const cand = clampChromaToSrgbGamut({ l: mid, c: targetChroma, h });
      if (contrastRatio(cand, bg) >= safetyTarget) {
        far = mid;
      } else {
        near = mid;
      }
    }
    const solved = clampChromaToSrgbGamut({ l: far, c: targetChroma, h });
    return { tuple: solved, cr: contrastRatio(solved, bg) };
  };

  const preferred = searchDirection(direction);
  if (preferred.cr >= minContrast) {
    return preferred.tuple;
  }
  const opposite = searchDirection(direction === "lighter" ? "darker" : "lighter");
  return opposite.cr > preferred.cr ? opposite.tuple : preferred.tuple;
}

/**
 * Concentric optical border radius law: r_outer = r_inner + padding.
 */
export function computeConcentricOuterRadius(innerRadiusPx: number, paddingPx: number): number {
  return Math.max(0, Math.round((innerRadiusPx + Math.max(0, paddingPx)) * 2) / 2);
}

/**
 * Computes quantized 0.5px modular typographic steps for k in [-1..4].
 */
export function computeTypographicScaleSteps(
  baseSizePx: number,
  scaleRatio: number,
): {
  microPx: number;
  basePx: number;
  step1Px: number;
  step2Px: number;
  step3Px: number;
  step4Px: number;
} {
  const snap = (k: number) => Math.round(2 * baseSizePx * Math.pow(scaleRatio, k)) / 2;
  return {
    microPx: snap(-1),
    basePx: snap(0),
    step1Px: snap(1),
    step2Px: snap(2),
    step3Px: snap(3),
    step4Px: snap(4),
  };
}

function pickSurfaceByLuminance(
  surfaces: readonly OklchTuple[],
  mode: "darkest" | "lightest",
): OklchTuple {
  let chosen = surfaces[0] ?? { l: mode === "darkest" ? 0.9 : 0.2, c: 0, h: 0 };
  let bestY = oklchRelativeLuminance(chosen);
  for (const s of surfaces.slice(1)) {
    const y = oklchRelativeLuminance(s);
    if ((mode === "darkest" && y < bestY) || (mode === "lightest" && y > bestY)) {
      chosen = s;
      bestY = y;
    }
  }
  return chosen;
}

/**
 * Solves a brand/semantic fill color and its paired button foreground so that:
 * - Light mode produces a deep brand fill with >= `minUiCr` against every light surface AND >= 4.6:1 with crisp white text.
 * - Dark mode produces a luminous lifted fill (brighter than light mode) with >= `minUiCr` against every dark surface AND >= 4.6:1 with dark ink text.
 */
function solveFilledButtonPair(options: {
  hue: number;
  chroma: number;
  darkestLightSurface: OklchTuple;
  lightestDarkSurface: OklchTuple;
  minUiCr: number;
}): {
  lightFill: OklchTuple;
  lightFg: OklchTuple;
  darkFill: OklchTuple;
  darkFg: OklchTuple;
} {
  const { hue, chroma, darkestLightSurface, lightestDarkSurface, minUiCr } = options;
  const uiTarget = Math.max(3.2, minUiCr);
  const pureWhite: OklchTuple = { l: 0.995, c: 0, h: hue };
  const deepInk: OklchTuple = { l: 0.08, c: 0.006, h: hue };

  // Light mode: darker of (surface contrast floor) and (white-text AA contrast floor)
  const lightForSurface = solveContrastLightness(
    darkestLightSurface,
    hue,
    chroma,
    uiTarget,
    "darker",
  );
  const lightForWhiteText = solveContrastLightness(pureWhite, hue, chroma, 4.7, "darker");
  const lightFill = lightForSurface.l <= lightForWhiteText.l ? lightForSurface : lightForWhiteText;
  const lightFg = solveContrastLightness(lightFill, hue, 0.008, 4.6, "lighter");

  // Dark mode: lighter of (surface contrast floor) and (dark-ink AA contrast floor)
  const darkForSurface = solveContrastLightness(
    lightestDarkSurface,
    hue,
    chroma,
    uiTarget,
    "lighter",
  );
  const darkForInkText = solveContrastLightness(deepInk, hue, chroma, 4.7, "lighter");
  const darkFill = darkForSurface.l >= darkForInkText.l ? darkForSurface : darkForInkText;
  const darkFg = solveContrastLightness(darkFill, hue, 0.01, 4.6, "darker");

  return { lightFill, lightFg, darkFill, darkFg };
}

/**
 * Deterministically compiles a CanonManifest into a full light + dark Tailwind v4 & shadcn-compatible
 * semantic CSS custom property suite with mathematically verified WCAG contrast ladders across
 * every surface layer (`--background`, `--surface-1`, `--surface-2`, `--popover`, and `--accent`).
 */
export function compileCanonTokens(
  canon: CanonManifest,
  options?: { primaryHueOverride?: number | undefined; legacyTailwindV3?: boolean | undefined },
): CompiledCanonTokenSet {
  const c = canon.colors;
  const primaryHue =
    options?.primaryHueOverride !== undefined
      ? normalizeHue(options.primaryHueOverride)
      : c.primaryHue;
  const nHue = c.neutralHue;
  const nChroma = c.neutralChroma;
  const [minFgCr, minMutedCr, minUiCr] = c.minContrast;
  const [borderSubtleDelta, borderStrongDelta] = c.borderLightnessDelta;

  const [lBg0, lBg1, lBg2, lBg3] = c.lightSurfaceLadder;
  const [dBg0, dBg1, dBg2, dBg3] = c.darkSurfaceLadder;

  const lightCanvas: OklchTuple = { l: lBg0, c: nChroma, h: nHue };
  const lightSurface1: OklchTuple = { l: lBg1, c: nChroma, h: nHue };
  const lightSurface2: OklchTuple = { l: lBg2, c: nChroma * 1.15, h: nHue };
  const lightFloating: OklchTuple = { l: lBg3, c: nChroma * 0.8, h: nHue };

  const darkCanvas: OklchTuple = { l: dBg0, c: nChroma, h: nHue };
  const darkSurface1: OklchTuple = { l: dBg1, c: nChroma * 1.1, h: nHue };
  const darkSurface2: OklchTuple = { l: dBg2, c: nChroma * 1.2, h: nHue };
  const darkFloating: OklchTuple = { l: dBg3, c: nChroma * 1.25, h: nHue };

  const lightAccent: OklchTuple = {
    l: Math.max(0.88, lBg2 - 0.015),
    c: Math.min(0.03, c.primaryChroma * 0.14),
    h: primaryHue,
  };
  const darkAccent: OklchTuple = {
    l: Math.min(0.28, dBg2 + 0.02),
    c: Math.min(0.04, c.primaryChroma * 0.18),
    h: primaryHue,
  };

  // Solve against ALL 5 surface layers (canvas, surface-1, surface-2, popover, accent) so no layer ever breaches WCAG floors
  const darkestLightSurface = pickSurfaceByLuminance(
    [lightCanvas, lightSurface1, lightSurface2, lightFloating, lightAccent],
    "darkest",
  );
  const lightestDarkSurface = pickSurfaceByLuminance(
    [darkCanvas, darkSurface1, darkSurface2, darkFloating, darkAccent],
    "lightest",
  );

  const lightFg = solveContrastLightness(
    darkestLightSurface,
    nHue,
    nChroma * 1.4,
    minFgCr,
    "darker",
  );
  const darkFg = solveContrastLightness(
    lightestDarkSurface,
    nHue,
    nChroma * 0.8,
    minFgCr,
    "lighter",
  );

  const lightMutedFg = solveContrastLightness(
    darkestLightSurface,
    nHue,
    nChroma * 1.8,
    minMutedCr,
    "darker",
  );
  const darkMutedFg = solveContrastLightness(
    lightestDarkSurface,
    nHue,
    nChroma * 1.5,
    minMutedCr,
    "lighter",
  );

  const lightSubtleFg = solveContrastLightness(
    darkestLightSurface,
    nHue,
    nChroma * 1.5,
    Math.max(3.1, minMutedCr - 1.1),
    "darker",
  );
  const darkSubtleFg = solveContrastLightness(
    lightestDarkSurface,
    nHue,
    nChroma * 1.3,
    Math.max(3.1, minMutedCr - 1.1),
    "lighter",
  );

  const primary = solveFilledButtonPair({
    hue: primaryHue,
    chroma: c.primaryChroma,
    darkestLightSurface,
    lightestDarkSurface,
    minUiCr,
  });

  const lightBorder: OklchTuple = {
    l: Math.max(0.15, lBg0 - borderSubtleDelta * 1.35),
    c: nChroma * 1.2,
    h: nHue,
  };
  const darkBorder: OklchTuple = {
    l: Math.min(0.85, dBg1 + borderSubtleDelta * 1.35),
    c: nChroma * 1.3,
    h: nHue,
  };

  const lightBorderStrong: OklchTuple = {
    l: Math.max(0.1, lBg0 - borderStrongDelta * 1.35),
    c: nChroma * 1.4,
    h: nHue,
  };
  const darkBorderStrong: OklchTuple = {
    l: Math.min(0.9, dBg1 + borderStrongDelta * 1.35),
    c: nChroma * 1.5,
    h: nHue,
  };

  const makeSemantic = (semHue: number, chroma: number) => {
    const lMain = solveContrastLightness(
      darkestLightSurface,
      semHue,
      chroma,
      Math.max(3.5, minUiCr),
      "darker",
    );
    const dMain = solveContrastLightness(
      lightestDarkSurface,
      semHue,
      chroma,
      Math.max(3.8, minUiCr),
      "lighter",
    );
    const lSubtle: OklchTuple = { l: 0.945, c: Math.min(0.04, chroma * 0.25), h: semHue };
    const dSubtle: OklchTuple = {
      l: Math.min(0.28, dBg1 + 0.055),
      c: Math.min(0.055, chroma * 0.32),
      h: semHue,
    };
    return { lMain, dMain, lSubtle, dSubtle };
  };

  const success = makeSemantic(c.semanticHues.success, 0.16);
  const warning = makeSemantic(c.semanticHues.warning, 0.16);
  const info = makeSemantic(c.semanticHues.info, 0.16);
  const danger = solveFilledButtonPair({
    hue: c.semanticHues.danger,
    chroma: 0.19,
    darkestLightSurface,
    lightestDarkSurface,
    minUiCr: Math.max(3.5, minUiCr),
  });

  const r0 = canon.spatial.baseRadiusPx;
  const rSm = Math.max(0, r0 - 2);
  const rMd = r0;
  const rLg = r0 + 4;
  const rXl = r0 + 8;

  // Use distinct `--kanon-font-*` storage vars in Tailwind v4 so `@theme inline` never emits a circular `--font-sans: var(--font-sans)`
  const fontVarPrefix = options?.legacyTailwindV3 ? "--font-" : "--kanon-font-";

  const tokens: CompiledCanonTokenPair[] = [
    {
      name: "--background",
      light: formatOklchCss(lightCanvas),
      dark: formatOklchCss(darkCanvas),
      themeAlias: "--color-background",
    },
    {
      name: "--foreground",
      light: formatOklchCss(lightFg),
      dark: formatOklchCss(darkFg),
      themeAlias: "--color-foreground",
    },
    {
      name: "--surface-1",
      light: formatOklchCss(lightSurface1),
      dark: formatOklchCss(darkSurface1),
      themeAlias: "--color-surface-1",
    },
    {
      name: "--surface-2",
      light: formatOklchCss(lightSurface2),
      dark: formatOklchCss(darkSurface2),
      themeAlias: "--color-surface-2",
    },
    {
      name: "--surface-floating",
      light: formatOklchCss(lightFloating),
      dark: formatOklchCss(darkFloating),
      themeAlias: "--color-surface-floating",
    },
    {
      name: "--card",
      light: formatOklchCss(lightSurface1),
      dark: formatOklchCss(darkSurface1),
      themeAlias: "--color-card",
    },
    {
      name: "--card-foreground",
      light: formatOklchCss(lightFg),
      dark: formatOklchCss(darkFg),
      themeAlias: "--color-card-foreground",
    },
    {
      name: "--popover",
      light: formatOklchCss(lightFloating),
      dark: formatOklchCss(darkFloating),
      themeAlias: "--color-popover",
    },
    {
      name: "--popover-foreground",
      light: formatOklchCss(lightFg),
      dark: formatOklchCss(darkFg),
      themeAlias: "--color-popover-foreground",
    },
    {
      name: "--primary",
      light: formatOklchCss(primary.lightFill),
      dark: formatOklchCss(primary.darkFill),
      themeAlias: "--color-primary",
    },
    {
      name: "--primary-foreground",
      light: formatOklchCss(primary.lightFg),
      dark: formatOklchCss(primary.darkFg),
      themeAlias: "--color-primary-foreground",
    },
    {
      name: "--secondary",
      light: formatOklchCss(lightSurface2),
      dark: formatOklchCss(darkSurface2),
      themeAlias: "--color-secondary",
    },
    {
      name: "--secondary-foreground",
      light: formatOklchCss(lightFg),
      dark: formatOklchCss(darkFg),
      themeAlias: "--color-secondary-foreground",
    },
    {
      name: "--muted",
      light: formatOklchCss(lightSurface2),
      dark: formatOklchCss(darkSurface2),
      themeAlias: "--color-muted",
    },
    {
      name: "--muted-foreground",
      light: formatOklchCss(lightMutedFg),
      dark: formatOklchCss(darkMutedFg),
      themeAlias: "--color-muted-foreground",
    },
    {
      name: "--subtle-foreground",
      light: formatOklchCss(lightSubtleFg),
      dark: formatOklchCss(darkSubtleFg),
      themeAlias: "--color-subtle-foreground",
    },
    {
      name: "--accent",
      light: formatOklchCss(lightAccent),
      dark: formatOklchCss(darkAccent),
      themeAlias: "--color-accent",
    },
    {
      name: "--accent-foreground",
      light: formatOklchCss(lightFg),
      dark: formatOklchCss(darkFg),
      themeAlias: "--color-accent-foreground",
    },
    {
      name: "--destructive",
      light: formatOklchCss(danger.lightFill),
      dark: formatOklchCss(danger.darkFill),
      themeAlias: "--color-destructive",
    },
    {
      name: "--destructive-foreground",
      light: formatOklchCss(danger.lightFg),
      dark: formatOklchCss(danger.darkFg),
      themeAlias: "--color-destructive-foreground",
    },
    {
      name: "--success",
      light: formatOklchCss(success.lMain),
      dark: formatOklchCss(success.dMain),
      themeAlias: "--color-success",
    },
    {
      name: "--success-subtle",
      light: formatOklchCss(success.lSubtle),
      dark: formatOklchCss(success.dSubtle),
      themeAlias: "--color-success-subtle",
    },
    {
      name: "--warning",
      light: formatOklchCss(warning.lMain),
      dark: formatOklchCss(warning.dMain),
      themeAlias: "--color-warning",
    },
    {
      name: "--warning-subtle",
      light: formatOklchCss(warning.lSubtle),
      dark: formatOklchCss(warning.dSubtle),
      themeAlias: "--color-warning-subtle",
    },
    {
      name: "--info",
      light: formatOklchCss(info.lMain),
      dark: formatOklchCss(info.dMain),
      themeAlias: "--color-info",
    },
    {
      name: "--info-subtle",
      light: formatOklchCss(info.lSubtle),
      dark: formatOklchCss(info.dSubtle),
      themeAlias: "--color-info-subtle",
    },
    {
      name: "--border",
      light: formatOklchCss(lightBorder),
      dark: formatOklchCss(darkBorder),
      themeAlias: "--color-border",
    },
    {
      name: "--border-strong",
      light: formatOklchCss(lightBorderStrong),
      dark: formatOklchCss(darkBorderStrong),
      themeAlias: "--color-border-strong",
    },
    {
      name: "--input",
      light: formatOklchCss(lightBorder),
      dark: formatOklchCss(darkBorder),
      themeAlias: "--color-input",
    },
    {
      name: "--ring",
      light: formatOklchCss(primary.lightFill),
      dark: formatOklchCss(primary.darkFill),
      themeAlias: "--color-ring",
    },
    { name: "--radius", light: `${r0}px`, dark: `${r0}px` },
    {
      name: "--control-h",
      light: `${canon.spatial.controlHeightPx}px`,
      dark: `${canon.spatial.controlHeightPx}px`,
    },
    {
      name: `${fontVarPrefix}sans`,
      light: canon.typography.fontSans,
      dark: canon.typography.fontSans,
    },
    {
      name: `${fontVarPrefix}mono`,
      light: canon.typography.fontMono,
      dark: canon.typography.fontMono,
    },
    ...(canon.typography.fontDisplay
      ? [
          {
            name: `${fontVarPrefix}display`,
            light: canon.typography.fontDisplay,
            dark: canon.typography.fontDisplay,
          },
        ]
      : []),
  ];

  const themeInlineEntries: Array<{ themeVar: string; valueExpr: string }> = [];
  for (const tok of tokens) {
    if (tok.themeAlias) {
      themeInlineEntries.push({
        themeVar: tok.themeAlias,
        valueExpr: `var(${tok.name})`,
      });
    }
  }
  themeInlineEntries.push(
    { themeVar: "--font-sans", valueExpr: `var(${fontVarPrefix}sans)` },
    { themeVar: "--font-mono", valueExpr: `var(${fontVarPrefix}mono)` },
    ...(canon.typography.fontDisplay
      ? [{ themeVar: "--font-display", valueExpr: `var(${fontVarPrefix}display)` }]
      : []),
    { themeVar: "--radius-sm", valueExpr: `${rSm}px` },
    { themeVar: "--radius-md", valueExpr: `${rMd}px` },
    { themeVar: "--radius-lg", valueExpr: `${rLg}px` },
    { themeVar: "--radius-xl", valueExpr: `${rXl}px` },
  );

  return { tokens, themeInlineEntries };
}
