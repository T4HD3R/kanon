import type { SurfaceArchetype } from "@kanon-ui/core";

export interface ViewportSpec {
  id: string;
  width: number;
  height: number;
  isMobile: boolean;
  hasTouch: boolean;
}

export interface InteractiveControlMeasurement {
  selector: string;
  width: number;
  height: number;
  isTopmostAtCenter: boolean;
  occludedBySelector?: string | undefined;
}

export interface ClippedPaneMeasurement {
  selector: string;
  scrollWidth: number;
  clientWidth: number;
}

export interface TextContrastMeasurement {
  selector: string;
  textPreview: string;
  fgRgba: [number, number, number, number];
  bgRgba: [number, number, number, number];
  fontSizePx: number;
  fontWeight: number;
}

export interface DomGeometrySnapshot {
  viewportWidth: number;
  viewportHeight: number;
  docScrollWidth: number;
  docScrollHeight: number;
  controls: InteractiveControlMeasurement[];
  clippedPanes: ClippedPaneMeasurement[];
  textNodes: TextContrastMeasurement[];
  functionalAreaRatio: number;
  landmarks: string[];
}

export type GeometryOracleId =
  | "kanon/viewport-overflow"
  | "kanon/horizontal-clip"
  | "kanon/undersized-hit-target"
  | "kanon/control-occluded"
  | "kanon/runtime-low-contrast"
  | "kanon/low-workspace-density"
  | "kanon/missing-surface-landmark";

export interface GeometryViolation {
  oracle: GeometryOracleId;
  severity: "error" | "warn";
  theme: "light" | "dark";
  viewport: string;
  route: string;
  state: string;
  selector?: string | undefined;
  message: string;
}

export function getViewportsForSurface(surface: SurfaceArchetype): ViewportSpec[] {
  switch (surface) {
    case "mobile-app":
      return [
        { id: "390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
        { id: "360x800", width: 360, height: 800, isMobile: true, hasTouch: true },
      ];
    case "editorial-web":
      return [
        { id: "1440x900", width: 1440, height: 900, isMobile: false, hasTouch: false },
        { id: "390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
      ];
    case "desktop-app":
    case "dense-workspace":
      return [
        { id: "1440x900", width: 1440, height: 900, isMobile: false, hasTouch: false },
        { id: "1024x720", width: 1024, height: 720, isMobile: false, hasTouch: false },
      ];
  }
}

function srgbByteToLinear(channel255: number): number {
  const c = Math.max(0, Math.min(255, channel255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function compositeRgbaOverOpaque(
  fg: readonly [number, number, number, number],
  bg: readonly [number, number, number, number],
): [number, number, number] {
  const alpha = Math.max(0, Math.min(1, fg[3]));
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

export function computeRgbaContrastRatio(
  fgRgba: readonly [number, number, number, number],
  bgRgba: readonly [number, number, number, number],
): number {
  const effectiveBg: [number, number, number, number] = [bgRgba[0], bgRgba[1], bgRgba[2], 1];
  const compositedFg = compositeRgbaOverOpaque(fgRgba, effectiveBg);
  const lumFg =
    0.2126 * srgbByteToLinear(compositedFg[0]) +
    0.7152 * srgbByteToLinear(compositedFg[1]) +
    0.0722 * srgbByteToLinear(compositedFg[2]);
  const lumBg =
    0.2126 * srgbByteToLinear(effectiveBg[0]) +
    0.7152 * srgbByteToLinear(effectiveBg[1]) +
    0.0722 * srgbByteToLinear(effectiveBg[2]);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface EvaluateSnapshotContext {
  surface: SurfaceArchetype;
  theme: "light" | "dark";
  viewport: ViewportSpec;
  route: string;
  state: string;
  minHitTargetPx?: number | undefined;
}

/**
 * Evaluates all 5 deterministic DOM Geometry Oracles on a captured browser snapshot.
 */
export function evaluateDomGeometrySnapshot(
  snapshot: DomGeometrySnapshot,
  ctx: EvaluateSnapshotContext,
): GeometryViolation[] {
  const violations: GeometryViolation[] = [];
  const baseMeta = {
    theme: ctx.theme,
    viewport: ctx.viewport.id,
    route: ctx.route,
    state: ctx.state,
  };

  // 1. Viewport & Pane Overflow Oracle
  const locksDocumentScroll =
    ctx.surface === "desktop-app" ||
    ctx.surface === "dense-workspace" ||
    ctx.surface === "mobile-app";
  if (locksDocumentScroll && snapshot.docScrollHeight > snapshot.viewportHeight + 1) {
    violations.push({
      ...baseMeta,
      oracle: "kanon/viewport-overflow",
      severity: "error",
      selector: "document.documentElement",
      message: `Document vertical scroll leaked (${snapshot.docScrollHeight}px > ${snapshot.viewportHeight}px viewport) on locked "${ctx.surface}" surface.`,
    });
  }
  if (snapshot.docScrollWidth > snapshot.viewportWidth + 1) {
    violations.push({
      ...baseMeta,
      oracle: "kanon/viewport-overflow",
      severity: "error",
      selector: "document.documentElement",
      message: `Horizontal viewport overflow (${snapshot.docScrollWidth}px > ${snapshot.viewportWidth}px).`,
    });
  }
  for (const pane of snapshot.clippedPanes) {
    if (pane.scrollWidth > pane.clientWidth + 4) {
      violations.push({
        ...baseMeta,
        oracle: "kanon/horizontal-clip",
        severity: "warn",
        selector: pane.selector,
        message: `Container clips horizontal content (${pane.scrollWidth}px > ${pane.clientWidth}px) without text-ellipsis.`,
      });
    }
  }

  // 2. Hit-Target Size & Occlusion Oracle
  const minHitPx =
    ctx.minHitTargetPx ?? (ctx.surface === "mobile-app" || ctx.viewport.hasTouch ? 44 : 24);
  for (const ctrl of snapshot.controls) {
    if (ctrl.width < minHitPx || ctrl.height < minHitPx) {
      violations.push({
        ...baseMeta,
        oracle: "kanon/undersized-hit-target",
        severity: ctx.surface === "mobile-app" ? "error" : "warn",
        selector: ctrl.selector,
        message: `Interactive control hit target is ${Math.round(ctrl.width)}x${Math.round(ctrl.height)}px (minimum for ${ctx.surface}: ${minHitPx}x${minHitPx}px).`,
      });
    }
    if (!ctrl.isTopmostAtCenter) {
      violations.push({
        ...baseMeta,
        oracle: "kanon/control-occluded",
        severity: "error",
        selector: ctrl.selector,
        message: `Interactive control center is occluded by "${ctrl.occludedBySelector ?? "overlay"}".`,
      });
    }
  }

  // 3. Computed WCAG Luminance Contrast Oracle
  for (const node of snapshot.textNodes) {
    const isLargeText =
      node.fontSizePx >= 24 || (node.fontSizePx >= 18.66 && node.fontWeight >= 700);
    const minRatio = isLargeText ? 3.0 : 4.5;
    const ratio = computeRgbaContrastRatio(node.fgRgba, node.bgRgba);
    if (ratio + 0.05 < minRatio) {
      violations.push({
        ...baseMeta,
        oracle: "kanon/runtime-low-contrast",
        severity: "error",
        selector: node.selector,
        message: `Text "${node.textPreview.slice(0, 28)}" has computed WCAG contrast ${ratio.toFixed(2)}:1 (minimum ${minRatio.toFixed(1)}:1).`,
      });
    }
  }

  // 4. Effective Viewport Information Density Oracle (Anti-Empty-Hero Detector)
  if (
    (ctx.surface === "desktop-app" || ctx.surface === "dense-workspace") &&
    ctx.state === "ready" &&
    ctx.viewport.width >= 1024 &&
    snapshot.functionalAreaRatio < 0.18
  ) {
    violations.push({
      ...baseMeta,
      oracle: "kanon/low-workspace-density",
      severity: "warn",
      selector: "main",
      message: `Only ${Math.round(snapshot.functionalAreaRatio * 100)}% of ${ctx.viewport.id} workspace viewport contains functional controls/data (minimum 18%; typical of Hero whitespace leak).`,
    });
  }

  // 5. Landmark Accessibility Snapshot Oracle
  if (!snapshot.landmarks.includes("main")) {
    violations.push({
      ...baseMeta,
      oracle: "kanon/missing-surface-landmark",
      severity: "warn",
      selector: "body",
      message: `Rendered surface is missing a semantic <main> landmark.`,
    });
  }

  return violations;
}

/**
 * Self-contained browser evaluation script string passed to Playwright `page.evaluate(...)`
 * so TypeScript Node compilation never requires DOM `lib` globals.
 */
export const BROWSER_DOM_SNAPSHOT_SCRIPT = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docEl = document.documentElement;

  const colorCache = new Map();
  let colorCtx = null;
  let colorCtxAttempted = false;
  const getColorCtx = () => {
    if (colorCtxAttempted) return colorCtx;
    colorCtxAttempted = true;
    try {
      const c = document.createElement("canvas");
      c.width = 1;
      c.height = 1;
      colorCtx = c.getContext("2d", { willReadFrequently: true });
    } catch {
      colorCtx = null;
    }
    return colorCtx;
  };

  const RGBA_FAST_RE = /^rgba?\\(\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+)(%?))?\\s*\\)$/i;

  const parseRgba = (raw) => {
    const str = (raw || "").trim();
    if (!str || str === "transparent") return [0, 0, 0, 0];
    const cached = colorCache.get(str);
    if (cached) return cached;

    const m = RGBA_FAST_RE.exec(str);
    if (m) {
      const rawAlpha = m[4] !== undefined ? Number(m[4]) : 1;
      const alpha = m[5] === "%" ? rawAlpha / 100 : rawAlpha;
      const parsed = [
        Math.max(0, Math.min(255, Number(m[1]))),
        Math.max(0, Math.min(255, Number(m[2]))),
        Math.max(0, Math.min(255, Number(m[3]))),
        Math.max(0, Math.min(1, alpha)),
      ];
      colorCache.set(str, parsed);
      return parsed;
    }

    // Fallback to Chromium's native 2D canvas resolver for CSS Color 4 (oklch, oklab, color(srgb ...), hsl, color-mix)
    const ctx = getColorCtx();
    if (!ctx) return [0, 0, 0, 0];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = str;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    const resolved = [data[0] || 0, data[1] || 0, data[2] || 0, (data[3] || 0) / 255];
    colorCache.set(str, resolved);
    return resolved;
  };

  const describeEl = (el) => {
    if (!el || !el.tagName) return "unknown";
    const tag = el.tagName.toLowerCase();
    const id = el.id ? "#" + el.id : "";
    const slot = el.getAttribute && el.getAttribute("data-kanon-slot");
    return slot ? tag + "[data-kanon-slot=" + slot + "]" : tag + id;
  };

  const isHidden = (el, checkAria) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (checkAria && cur.getAttribute && cur.getAttribute("aria-hidden") === "true") {
        return true;
      }
      const s = window.getComputedStyle(cur);
      if (
        s.display === "none" ||
        s.visibility === "hidden" ||
        s.visibility === "collapse" ||
        Number(s.opacity) === 0
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const isSrOnlyOrClipped = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.classList && cur.classList.contains("sr-only")) return true;
      const s = window.getComputedStyle(cur);
      if (
        s.clip === "rect(0px, 0px, 0px, 0px)" ||
        s.clipPath === "inset(50%)" ||
        s.clipPath === "inset(100%)"
      ) {
        return true;
      }
      if (
        s.overflow === "hidden" ||
        s.overflow === "clip" ||
        s.overflowX === "hidden" ||
        s.overflowY === "hidden"
      ) {
        const r = cur.getBoundingClientRect();
        if (r.width <= 2 || r.height <= 2) return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const isDarkTheme = () => {
    if (docEl.classList && docEl.classList.contains("dark")) return true;
    if (docEl.getAttribute && docEl.getAttribute("data-theme") === "dark") return true;
    if (document.body && document.body.getAttribute && document.body.getAttribute("data-theme") === "dark") {
      return true;
    }
    const explicitLight =
      (docEl.classList && docEl.classList.contains("light")) ||
      (docEl.getAttribute && docEl.getAttribute("data-theme") === "light") ||
      (document.body && document.body.getAttribute && document.body.getAttribute("data-theme") === "light");
    if (explicitLight) return false;
    return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  };

  const resolveBg = (startEl) => {
    let cur = startEl;
    const chain = [];
    while (cur && cur.nodeType === 1) {
      const bg = parseRgba(window.getComputedStyle(cur).backgroundColor);
      if (bg[3] > 0) chain.unshift(bg);
      cur = cur.parentElement;
    }
    let acc = isDarkTheme() ? [9, 9, 11, 1] : [255, 255, 255, 1];
    for (const layer of chain) {
      const a = Math.max(0, Math.min(1, layer[3]));
      acc = [
        layer[0] * a + acc[0] * (1 - a),
        layer[1] * a + acc[1] * (1 - a),
        layer[2] * a + acc[2] * (1 - a),
        1,
      ];
    }
    return acc;
  };

  const controls = [];
  const interactiveEls = document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]');
  for (const el of interactiveEls) {
    if (isHidden(el, true)) continue;
    if (
      Boolean(el.disabled) ||
      (el.hasAttribute && el.hasAttribute("disabled")) ||
      (el.getAttribute && el.getAttribute("aria-disabled") === "true") ||
      (el.closest && el.closest("fieldset[disabled]"))
    ) {
      continue;
    }
    const style = window.getComputedStyle(el);
    // WCAG 2.5.8 exempts inline text links constrained by prose line-height
    if (
      el.tagName &&
      el.tagName.toLowerCase() === "a" &&
      (style.display === "inline" || !style.display) &&
      el.closest &&
      el.closest("p, li, blockquote, dd") &&
      !el.closest("nav, [role='navigation']")
    ) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let isTopmostAtCenter = true;
    let occludedBySelector = undefined;
    if (cx >= 0 && cy >= 0 && cx < vw && cy < vh) {
      const hit = document.elementFromPoint(cx, cy);
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
        isTopmostAtCenter = false;
        occludedBySelector = describeEl(hit);
      }
    }
    controls.push({
      selector: describeEl(el),
      width: rect.width,
      height: rect.height,
      isTopmostAtCenter,
      occludedBySelector,
    });
  }

  const clippedPanes = [];
  for (const el of document.querySelectorAll("div, section, main, aside")) {
    if (isHidden(el, false) || isSrOnlyOrClipped(el)) continue;
    const style = window.getComputedStyle(el);
    if (
      (style.overflowX === "hidden" || style.overflowX === "clip") &&
      style.textOverflow !== "ellipsis" &&
      el.clientWidth > 2 &&
      el.clientHeight > 2 &&
      el.scrollWidth > el.clientWidth + 4
    ) {
      clippedPanes.push({
        selector: describeEl(el),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      });
    }
  }

  const textNodes = [];
  const walker = document.createTreeWalker(document.body || docEl, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode()) && textNodes.length < 120) {
    const txt = (n.nodeValue || "").trim();
    if (!txt) continue;
    const parent = n.parentElement;
    if (!parent) continue;
    const parentTag = parent.tagName ? parent.tagName.toUpperCase() : "";
    if (parentTag === "SCRIPT" || parentTag === "STYLE" || parentTag === "NOSCRIPT" || parentTag === "TEMPLATE") {
      continue;
    }
    if (isHidden(parent, false) || isSrOnlyOrClipped(parent)) continue;
    const rect = parent.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) continue;
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) continue;
    const style = window.getComputedStyle(parent);
    textNodes.push({
      selector: describeEl(parent),
      textPreview: txt.slice(0, 32),
      fgRgba: parseRgba(style.color),
      bgRgba: resolveBg(parent),
      fontSizePx: parseFloat(style.fontSize) || 14,
      fontWeight: parseInt(style.fontWeight, 10) || 400,
    });
  }

  const functionalSet = new Set();
  for (const el of document.querySelectorAll("table, form, nav, aside, button, input, [role='grid'], [role='listbox']")) {
    if (!isHidden(el, false)) {
      functionalSet.add(el);
    }
  }
  let functionalArea = 0;
  for (const el of functionalSet) {
    let ancestor = el.parentElement;
    let nested = false;
    while (ancestor) {
      if (functionalSet.has(ancestor)) {
        nested = true;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    if (nested) continue;
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
    const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
    functionalArea += w * h;
  }
  const functionalAreaRatio = Math.min(1, functionalArea / Math.max(1, vw * vh));

  const landmarks = [];
  if (document.querySelector("main, [role='main']")) landmarks.push("main");
  if (document.querySelector("nav, [role='navigation']")) landmarks.push("navigation");
  if (document.querySelector("header, [role='banner']")) landmarks.push("banner");
  if (document.querySelector("aside, [role='complementary']")) landmarks.push("complementary");
  if (document.querySelector("footer, [role='contentinfo']")) landmarks.push("contentinfo");

  return {
    viewportWidth: vw,
    viewportHeight: vh,
    docScrollWidth: docEl.scrollWidth,
    docScrollHeight: docEl.scrollHeight,
    controls,
    clippedPanes,
    textNodes,
    functionalAreaRatio,
    landmarks,
  };
})()`;
