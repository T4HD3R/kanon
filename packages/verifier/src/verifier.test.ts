import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { KANON_PATHS, KanonConfigSchema, KanonError } from "@kanon-ui/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  BROWSER_DOM_SNAPSHOT_SCRIPT,
  buildContactSheetWebp,
  buildTargetUrl,
  computeContactSheetGrid,
  computeRgbaContrastRatio,
  type DomGeometrySnapshot,
  evaluateDomGeometrySnapshot,
  getViewportsForSurface,
  loadStatesFromUiSpec,
  type PlaywrightContextOptions,
  type PlaywrightDriverLike,
  renderCellHeaderSvg,
  type SharpFactoryLike,
  type SharpPipelineLike,
  validateVerifyUrl,
  verifyLiveSurface,
} from "./index.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "kanon-verifier-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const mockSharp: SharpFactoryLike = () => {
  const pipe: SharpPipelineLike = {
    resize: () => pipe,
    png: () => pipe,
    composite: () => pipe,
    webp: () => pipe,
    toBuffer: async () => Buffer.from("RIFF-WEBP-CONTACT-SHEET"),
  };
  return pipe;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@kanon-ui/verifier URL & Path Security", () => {
  it("accepts loopback http/https URLs and rejects file://, non-http, and remote SSRF URLs by default", () => {
    expect(validateVerifyUrl("http://localhost:3000").origin).toBe("http://localhost:3000");
    expect(validateVerifyUrl("http://127.0.0.1:4173/app").origin).toBe("http://127.0.0.1:4173");
    expect(validateVerifyUrl("http://[::1]:5173").origin).toBe("http://[::1]:5173");
    expect(validateVerifyUrl("https://admin.localhost:8443").origin).toBe(
      "https://admin.localhost:8443",
    );

    const blockedUrls = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://localhost/index.html",
      "https://example.com",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost.evil.com:3000",
      "not-a-valid-url",
    ];
    for (const candidate of blockedUrls) {
      let caught: unknown;
      try {
        validateVerifyUrl(candidate);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(KanonError);
      expect((caught as KanonError).code).toBe("KANON_UNSAFE_URL");
    }

    // Remote URLs require explicit opt-in, while file:// stays blocked even with allowRemoteUrl
    expect(validateVerifyUrl("https://staging.example.com/app", true).origin).toBe(
      "https://staging.example.com",
    );
    expect(() => validateVerifyUrl("file:///etc/passwd", true)).toThrowError(KanonError);
  });

  it("enforces exact same-origin routing in buildTargetUrl and sets __kanon_state", () => {
    expect(buildTargetUrl("http://127.0.0.1:4173", "/settings?tab=keys", "ready")).toBe(
      "http://127.0.0.1:4173/settings?tab=keys",
    );
    expect(buildTargetUrl("http://127.0.0.1:4173", "/settings?tab=keys", "loading")).toBe(
      "http://127.0.0.1:4173/settings?tab=keys&__kanon_state=loading",
    );

    const escapingRoutes = [
      "https://evil.com/phish",
      "//evil.com/phish",
      "http://127.0.0.1:9999/other-port",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ];
    for (const route of escapingRoutes) {
      let caught: unknown;
      try {
        buildTargetUrl("http://127.0.0.1:4173", route, "ready");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(KanonError);
      expect((caught as KanonError).code).toBe("KANON_UNSAFE_URL");
    }
  });

  it("rejects viewId path traversal before launching Chromium", async () => {
    const dir = createTempDir();
    let launched = false;
    const guardDriver: PlaywrightDriverLike = {
      async launchChromium() {
        launched = true;
        throw new Error("should not launch");
      },
    };

    await Promise.all(
      ["../../../tmp/evil", "nested/view", "a..b", ""].map(async (badViewId) => {
        let caught: unknown;
        try {
          await verifyLiveSurface({
            url: "http://127.0.0.1:4173",
            cwd: dir,
            config: KanonConfigSchema.parse({ surface: "desktop-app" }),
            viewId: badViewId,
            playwrightDriver: guardDriver,
            sharpFactory: mockSharp,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(KanonError);
        expect((caught as KanonError).code).toBe("KANON_CONFLICTING_FLAGS");
      }),
    );
    expect(launched).toBe(false);
  });

  it("enforces workspaceRoot boundary for contact sheet output", async () => {
    const workspaceRoot = createTempDir("kanon-ws-");
    const outsideDir = createTempDir("kanon-outside-");
    let launched = false;
    const guardDriver: PlaywrightDriverLike = {
      async launchChromium() {
        launched = true;
        throw new Error("should not launch");
      },
    };

    let caught: unknown;
    try {
      await verifyLiveSurface({
        url: "http://127.0.0.1:4173",
        cwd: outsideDir,
        workspaceRoot,
        config: KanonConfigSchema.parse({ surface: "desktop-app" }),
        viewId: "main",
        playwrightDriver: guardDriver,
        sharpFactory: mockSharp,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(KanonError);
    expect((caught as KanonError).code).toBe("KANON_PATH_OUTSIDE_WORKSPACE");
    expect(launched).toBe(false);
  });
});

describe("@kanon-ui/verifier Contact Sheet & SVG Headers", () => {
  it("escapes XML entities, strips illegal XML 1.0 control chars, and truncates/clips long labels", () => {
    const rawLabel =
      `DARK \u0000\u0007\u0008\u000B\u000C\u001F <script>&"quote"'</script> ` + "A".repeat(120);
    const svgBuf = renderCellHeaderSvg(240, 28, rawLabel, false);
    const svg = svgBuf.toString("utf8");

    expect(svg).toContain('clip-path="url(#label-clip)"');
    expect(svg).toContain(
      '<clipPath id="label-clip"><rect x="10" y="0" width="164" height="28" />',
    );
    expect(svg).toContain("FAIL");
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    // Illegal XML 1.0 control chars must be stripped completely
    for (const ch of ["\u0000", "\u0007", "\u0008", "\u000B", "\u000C", "\u001F"]) {
      expect(svg).not.toContain(ch);
    }
    // Label must be truncated with an ellipsis well before the badge
    const textMatch = /<text x="10"[^>]*>([^<]*)<\/text>/.exec(svg);
    expect(textMatch).not.toBeNull();
    expect(textMatch![1]!).toMatch(/…$/);
    expect(textMatch![1]!).not.toContain("A".repeat(40));
  });

  it("clamps contact sheet dimensions to <= 16000px for 24+ tall mobile cells and extreme grids", () => {
    const mobile24 = Array.from({ length: 24 }, (_, idx) => ({
      label: `MOBILE-${idx}`,
      passed: idx % 2 === 0,
      width: 390,
      height: 844,
      pngBuffer: Buffer.from(`png-${idx}`),
    }));
    const grid24 = computeContactSheetGrid(mobile24, 2);
    expect(grid24.placements).toHaveLength(24);
    expect(grid24.canvasWidth).toBeLessThanOrEqual(16000);
    expect(grid24.canvasHeight).toBeLessThanOrEqual(16000);

    // Extreme case: 300 tall mobile cells exceed column expansion and require proportional thumbnail scaling
    const mobile300 = Array.from({ length: 300 }, (_, idx) => ({
      label: `MOBILE-${idx}`,
      passed: true,
      width: 390,
      height: 844,
      pngBuffer: Buffer.from(`png-${idx}`),
    }));
    const grid300 = computeContactSheetGrid(mobile300, 2);
    expect(grid300.placements).toHaveLength(300);
    expect(grid300.canvasWidth).toBeLessThanOrEqual(16000);
    expect(grid300.canvasHeight).toBeLessThanOrEqual(16000);
    expect(grid300.cellThumbWidth).toBeLessThan(640);
  });

  it("caps concurrent sharp thumbnail resize operations to at most 4 in-flight", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let resizeCalls = 0;

    const trackingSharp: SharpFactoryLike = (input) => {
      const isThumb = Buffer.isBuffer(input);
      const pipe: SharpPipelineLike = {
        resize: () => pipe,
        png: () => pipe,
        composite: () => pipe,
        webp: () => pipe,
        toBuffer: async () => {
          if (isThumb) {
            resizeCalls += 1;
            inFlight += 1;
            if (inFlight > maxInFlight) {
              maxInFlight = inFlight;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
            inFlight -= 1;
            return Buffer.from("thumb");
          }
          return Buffer.from("RIFF-WEBP");
        },
      };
      return pipe;
    };

    const cells = Array.from({ length: 12 }, (_, idx) => ({
      label: `CELL-${idx}`,
      passed: true,
      width: 1440,
      height: 900,
      pngBuffer: Buffer.from(`raw-${idx}`),
    }));

    const out = await buildContactSheetWebp(cells, trackingSharp);
    expect(out.toString("utf8")).toBe("RIFF-WEBP");
    expect(resizeCalls).toBe(12);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
  });
});

describe("@kanon-ui/verifier UiSpec State Loader", () => {
  it("loads deduplicated stateMatrix states from .kanon/specs/<viewId>.json", () => {
    const dir = createTempDir();
    expect(loadStatesFromUiSpec(dir, dir, "missing")).toBeUndefined();

    const specsDir = path.join(dir, KANON_PATHS.specsDir);
    mkdirSync(specsDir, { recursive: true });
    writeFileSync(
      path.join(specsDir, "workbench.json"),
      JSON.stringify({
        id: "workbench",
        title: "SQL Workbench",
        surface: "desktop-app",
        reuseMap: [{ region: "main", action: "reuse", component: "DataTable", variants: [] }],
        stateMatrix: [
          { state: "ready", primitive: "DataTable", behavior: "Shows rows" },
          { state: "loading", primitive: "Skeleton", behavior: "Shows shimmer" },
          { state: "empty", primitive: "EmptyState", behavior: "Shows CTA" },
          { state: "loading", primitive: "Spinner", behavior: "Duplicate state is deduplicated" },
          { state: "error", primitive: "Alert", behavior: "Shows retry action" },
        ],
      }),
      "utf8",
    );

    expect(loadStatesFromUiSpec(dir, dir, "workbench")).toEqual([
      "ready",
      "loading",
      "empty",
      "error",
    ]);
    expect(() => loadStatesFromUiSpec(dir, dir, "../escape")).toThrowError(KanonError);
  });
});

describe("@kanon-ui/verifier DOM Geometry Oracles & Browser Snapshot Script", () => {
  it("computes accurate WCAG 2.x luminance contrast with alpha compositing", () => {
    expect(computeRgbaContrastRatio([255, 255, 255, 1], [0, 0, 0, 1])).toBeCloseTo(21, 1);
    expect(computeRgbaContrastRatio([150, 150, 150, 1], [170, 170, 170, 1])).toBeLessThan(1.5);
    const ratio = computeRgbaContrastRatio([255, 255, 255, 0.85], [15, 15, 18, 1]);
    expect(ratio).toBeGreaterThan(10);
  });

  it("flags viewport scroll leaks, undersized mobile hit targets, z-index occlusion, low contrast, aligned +4 clip threshold, and empty hero workspace density", () => {
    const badMobileSnapshot: DomGeometrySnapshot = {
      viewportWidth: 390,
      viewportHeight: 844,
      docScrollWidth: 430,
      docScrollHeight: 1600,
      controls: [
        {
          selector: "button#tiny-icon",
          width: 28,
          height: 28,
          isTopmostAtCenter: false,
          occludedBySelector: "div.floating-banner",
        },
      ],
      clippedPanes: [
        { selector: "div.within-tolerance", scrollWidth: 354, clientWidth: 350 },
        { selector: "div.card", scrollWidth: 420, clientWidth: 350 },
      ],
      textNodes: [
        {
          selector: "p.muted",
          textPreview: "Unreadable light gray on white",
          fgRgba: [205, 205, 205, 1],
          bgRgba: [255, 255, 255, 1],
          fontSizePx: 14,
          fontWeight: 400,
        },
      ],
      functionalAreaRatio: 0.1,
      landmarks: [],
    };

    const mobileViewport = getViewportsForSurface("mobile-app")[0]!;
    const mobileViolations = evaluateDomGeometrySnapshot(badMobileSnapshot, {
      surface: "mobile-app",
      theme: "light",
      viewport: mobileViewport,
      route: "/",
      state: "ready",
    });

    const oracles = new Set(mobileViolations.map((v) => v.oracle));
    expect(oracles).toContain("kanon/viewport-overflow");
    expect(oracles).toContain("kanon/horizontal-clip");
    expect(oracles).toContain("kanon/undersized-hit-target");
    expect(oracles).toContain("kanon/control-occluded");
    expect(oracles).toContain("kanon/runtime-low-contrast");
    expect(oracles).toContain("kanon/missing-surface-landmark");

    const clipViolations = mobileViolations.filter((v) => v.oracle === "kanon/horizontal-clip");
    expect(clipViolations).toHaveLength(1);
    expect(clipViolations[0]?.selector).toBe("div.card");

    const desktopViewport = getViewportsForSurface("desktop-app")[0]!;
    const emptyHeroDesktop: DomGeometrySnapshot = {
      viewportWidth: 1440,
      viewportHeight: 900,
      docScrollWidth: 1440,
      docScrollHeight: 900,
      controls: [{ selector: "button#cta", width: 120, height: 36, isTopmostAtCenter: true }],
      clippedPanes: [],
      textNodes: [],
      functionalAreaRatio: 0.07,
      landmarks: ["main"],
    };
    const desktopViolations = evaluateDomGeometrySnapshot(emptyHeroDesktop, {
      surface: "desktop-app",
      theme: "dark",
      viewport: desktopViewport,
      route: "/",
      state: "ready",
    });
    expect(desktopViolations.map((v) => v.oracle)).toEqual(["kanon/low-workspace-density"]);
  });

  it("executes BROWSER_DOM_SNAPSHOT_SCRIPT with OKLCH canvas fallback, accurate control/text/clip filters, non-double-counted functionalAreaRatio, and dark theme detection", () => {
    interface FakeEl {
      nodeType: 1;
      tagName: string;
      id: string;
      attrs: Record<string, string>;
      classes: Set<string>;
      style: Record<string, string>;
      rect: {
        left: number;
        top: number;
        right: number;
        bottom: number;
        width: number;
        height: number;
      };
      clientWidth: number;
      clientHeight: number;
      scrollWidth: number;
      scrollHeight: number;
      disabled?: boolean;
      parentElement: FakeEl | null;
      children: FakeEl[];
      classList: { contains: (c: string) => boolean };
      getAttribute: (name: string) => string | null;
      hasAttribute: (name: string) => boolean;
      getBoundingClientRect: () => FakeEl["rect"];
      contains: (other: FakeEl) => boolean;
      closest: (selector: string) => FakeEl | null;
    }

    const makeEl = (opts: {
      tag: string;
      id?: string;
      attrs?: Record<string, string>;
      classes?: string[];
      style?: Record<string, string>;
      rect?: { left: number; top: number; width: number; height: number };
      clientWidth?: number;
      clientHeight?: number;
      scrollWidth?: number;
      disabled?: boolean;
      parent?: FakeEl | null;
    }): FakeEl => {
      const r = opts.rect ?? { left: 0, top: 0, width: 100, height: 40 };
      const classes = new Set(opts.classes ?? []);
      const attrs = opts.attrs ?? {};
      const el: FakeEl = {
        nodeType: 1,
        tagName: opts.tag.toUpperCase(),
        id: opts.id ?? "",
        attrs,
        classes,
        style: {
          display: "block",
          visibility: "visible",
          opacity: "1",
          color: "rgb(240, 240, 245)",
          backgroundColor: "transparent",
          fontSize: "14px",
          fontWeight: "400",
          overflow: "visible",
          overflowX: "visible",
          overflowY: "visible",
          textOverflow: "clip",
          clip: "auto",
          clipPath: "none",
          ...opts.style,
        },
        rect: {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          right: r.left + r.width,
          bottom: r.top + r.height,
        },
        clientWidth: opts.clientWidth ?? r.width,
        clientHeight: opts.clientHeight ?? r.height,
        scrollWidth: opts.scrollWidth ?? opts.clientWidth ?? r.width,
        scrollHeight: r.height,
        ...(opts.disabled !== undefined ? { disabled: opts.disabled } : {}),
        parentElement: opts.parent ?? null,
        children: [],
        classList: { contains: (c) => classes.has(c) },
        getAttribute: (name) => (name in attrs ? attrs[name]! : null),
        hasAttribute: (name) => name in attrs,
        getBoundingClientRect: () => el.rect,
        contains: (other) => {
          let cur: FakeEl | null = other;
          while (cur) {
            if (cur === el) return true;
            cur = cur.parentElement;
          }
          return false;
        },
        closest: (selector) => {
          const parts = selector.split(",").map((p) => p.trim());
          let cur: FakeEl | null = el;
          while (cur) {
            for (const part of parts) {
              if (
                part === "fieldset[disabled]" &&
                cur.tagName === "FIELDSET" &&
                cur.hasAttribute("disabled")
              ) {
                return cur;
              }
              if (part === "[role='navigation']" && cur.getAttribute("role") === "navigation") {
                return cur;
              }
              if (cur.tagName.toLowerCase() === part.toLowerCase()) {
                return cur;
              }
            }
            cur = cur.parentElement;
          }
          return null;
        },
      };
      if (opts.parent) {
        opts.parent.children.push(el);
      }
      return el;
    };

    const docEl = makeEl({
      tag: "html",
      attrs: { "data-theme": "dark" },
      rect: { left: 0, top: 0, width: 1000, height: 1000 },
      scrollWidth: 1000,
    });
    const body = makeEl({
      tag: "body",
      parent: docEl,
      rect: { left: 0, top: 0, width: 1000, height: 1000 },
    });
    const main = makeEl({
      tag: "main",
      parent: body,
      attrs: { "data-kanon-slot": "content" },
      rect: { left: 0, top: 0, width: 900, height: 900 },
    });

    // Empty kanon slot should NOT inflate functionalAreaRatio
    const emptySlot = makeEl({
      tag: "div",
      id: "empty-slot",
      parent: main,
      attrs: { "data-kanon-slot": "workspace" },
      rect: { left: 0, top: 0, width: 900, height: 900 },
    });

    // Form (200x100 = 20,000px^2) containing nested button (80x32) — button must NOT be double-counted!
    const form = makeEl({
      tag: "form",
      id: "query-form",
      parent: main,
      rect: { left: 10, top: 10, width: 200, height: 100 },
    });
    const submitBtn = makeEl({
      tag: "button",
      id: "submit",
      parent: form,
      rect: { left: 20, top: 20, width: 80, height: 32 },
    });

    // Hidden / disabled / aria-hidden / opacity:0 ancestor / inline prose link controls (all must be skipped)
    const disabledBtn = makeEl({
      tag: "button",
      id: "disabled-btn",
      parent: main,
      disabled: true,
      rect: { left: 10, top: 120, width: 16, height: 16 },
    });
    const ariaDisabledBtn = makeEl({
      tag: "button",
      id: "aria-disabled-btn",
      parent: main,
      attrs: { "aria-disabled": "true" },
      rect: { left: 40, top: 120, width: 16, height: 16 },
    });
    const ariaHiddenWrap = makeEl({
      tag: "div",
      parent: main,
      attrs: { "aria-hidden": "true" },
      rect: { left: 70, top: 120, width: 40, height: 40 },
    });
    const ariaHiddenBtn = makeEl({
      tag: "button",
      id: "aria-hidden-btn",
      parent: ariaHiddenWrap,
      rect: { left: 70, top: 120, width: 16, height: 16 },
    });
    const opacityZeroWrap = makeEl({
      tag: "div",
      parent: main,
      style: { opacity: "0" },
      rect: { left: 120, top: 120, width: 100, height: 100 },
    });
    const hiddenByAncestorBtn = makeEl({
      tag: "button",
      id: "ancestor-opacity-btn",
      parent: opacityZeroWrap,
      rect: { left: 120, top: 120, width: 16, height: 16 },
    });
    const hiddenForm = makeEl({
      tag: "form",
      id: "hidden-form",
      parent: opacityZeroWrap,
      rect: { left: 0, top: 0, width: 500, height: 500 },
    });
    const proseP = makeEl({
      tag: "p",
      parent: main,
      rect: { left: 10, top: 180, width: 300, height: 24 },
    });
    const proseLink = makeEl({
      tag: "a",
      id: "prose-link",
      parent: proseP,
      attrs: { href: "/docs" },
      style: { display: "inline" },
      rect: { left: 10, top: 180, width: 36, height: 16 },
    });
    const nav = makeEl({
      tag: "nav",
      parent: body,
      rect: { left: 0, top: 0, width: 100, height: 100 }, // 10,000px^2
    });
    const navLink = makeEl({
      tag: "a",
      id: "nav-link",
      parent: nav,
      attrs: { href: "/home" },
      style: { display: "flex" },
      rect: { left: 10, top: 10, width: 80, height: 32 },
    });

    // Clipped panes: overflow-x: clip (> +4) MUST be detected; diff of 4 MUST be ignored
    const clippedClip = makeEl({
      tag: "div",
      id: "clip-pane",
      parent: main,
      style: { overflowX: "clip", textOverflow: "clip" },
      rect: { left: 10, top: 240, width: 200, height: 40 },
      clientWidth: 200,
      clientHeight: 40,
      scrollWidth: 220,
    });
    const clippedSubpixel = makeEl({
      tag: "div",
      id: "subpixel-pane",
      parent: main,
      style: { overflowX: "hidden", textOverflow: "clip" },
      rect: { left: 10, top: 290, width: 200, height: 40 },
      clientWidth: 200,
      clientHeight: 40,
      scrollWidth: 204,
    });

    // Text elements: OKLCH color + percentage alpha bg + sr-only + offscreen + opacity:0 ancestor
    const oklchSpan = makeEl({
      tag: "span",
      id: "oklch-text",
      parent: main,
      style: {
        color: "oklch(0.95 0.02 250)",
        backgroundColor: "rgb(20 20 30 / 50%)",
      },
      rect: { left: 10, top: 340, width: 120, height: 20 },
    });
    const srOnlySpan = makeEl({
      tag: "span",
      id: "sr-only-text",
      parent: main,
      classes: ["sr-only"],
      rect: { left: 10, top: 360, width: 1, height: 1 },
    });
    const offscreenSpan = makeEl({
      tag: "span",
      id: "offscreen-text",
      parent: main,
      rect: { left: 1500, top: 360, width: 120, height: 20 },
    });
    const opacityZeroSpan = makeEl({
      tag: "span",
      id: "invisible-text",
      parent: opacityZeroWrap,
      rect: { left: 120, top: 140, width: 80, height: 20 },
    });

    const interactiveList = [
      submitBtn,
      disabledBtn,
      ariaDisabledBtn,
      ariaHiddenBtn,
      hiddenByAncestorBtn,
      proseLink,
      navLink,
    ];
    const containerList = [emptySlot, clippedClip, clippedSubpixel, main];
    const functionalList = [form, submitBtn, nav, hiddenForm];
    const textNodesData = [
      { nodeValue: "OKLCH Heading", parentElement: oklchSpan },
      { nodeValue: "Screen Reader Only", parentElement: srOnlySpan },
      { nodeValue: "Offscreen Label", parentElement: offscreenSpan },
      { nodeValue: "Hidden By Opacity", parentElement: opacityZeroSpan },
    ];

    // Simulated 1x1 canvas that resolves oklch(0.95 0.02 250) -> [238, 242, 250, 255]
    let currentFill = "rgba(0, 0, 0, 0)";
    const fakeCanvasCtx = {
      clearRect: () => {},
      set fillStyle(v: string) {
        currentFill = v;
      },
      get fillStyle() {
        return currentFill;
      },
      fillRect: () => {},
      getImageData: () => ({
        data:
          currentFill === "oklch(0.95 0.02 250)"
            ? new Uint8ClampedArray([238, 242, 250, 255])
            : new Uint8ClampedArray([0, 0, 0, 0]),
      }),
    };

    const sandbox = {
      NodeFilter: { SHOW_TEXT: 4 },
      window: {
        innerWidth: 1000,
        innerHeight: 1000,
        getComputedStyle: (el: FakeEl) => el.style,
        matchMedia: () => ({ matches: false }),
      },
      document: {
        documentElement: docEl,
        body,
        createElement: (tag: string) =>
          tag === "canvas" ? { width: 0, height: 0, getContext: () => fakeCanvasCtx } : {},
        elementFromPoint: () => submitBtn,
        querySelector: (sel: string) => {
          if (sel.includes("main")) return main;
          if (sel.includes("nav")) return nav;
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.startsWith("button, a[href]")) return interactiveList;
          if (sel === "div, section, main, aside") return containerList;
          if (sel.startsWith("table, form, nav")) return functionalList;
          return [];
        },
        createTreeWalker: () => {
          let i = 0;
          return {
            nextNode: () => {
              const item = textNodesData[i];
              i += 1;
              return item ?? null;
            },
          };
        },
      },
    };

    const snapshot = vm.runInNewContext(
      BROWSER_DOM_SNAPSHOT_SCRIPT,
      sandbox,
    ) as DomGeometrySnapshot;

    // Only submitBtn and navLink survive control filtering
    expect(snapshot.controls.map((c) => c.selector)).toEqual(["button#submit", "a#nav-link"]);
    // Only clip-pane (> +4, overflowX: clip) survives clippedPanes filtering
    expect(snapshot.clippedPanes.map((p) => p.selector)).toEqual(["div#clip-pane"]);
    // Only visible on-screen OKLCH text survives textNodes filtering
    expect(snapshot.textNodes).toHaveLength(1);
    expect(snapshot.textNodes[0]?.fgRgba).toEqual([238, 242, 250, 1]);
    // Background composited rgb(20 20 30 / 50%) over dark data-theme base [9, 9, 11]
    expect(snapshot.textNodes[0]?.bgRgba[0]).toBeCloseTo(14.5, 1);
    expect(snapshot.textNodes[0]?.bgRgba[2]).toBeCloseTo(20.5, 1);
    // functionalAreaRatio = (form 20,000 + nav 10,000) / 1,000,000 = 0.03 (no slot inflation, no double-count, no hidden form)
    expect(snapshot.functionalAreaRatio).toBeCloseTo(0.03, 4);
    expect(snapshot.landmarks).toEqual(["main", "navigation"]);
  });
});

describe("@kanon-ui/verifier Live Orchestration & Peer Resolution", () => {
  it("creates fresh context per cell with viewport/isMobile/hasTouch/colorScheme, uses waitUntil: load, loads spec states, and writes WebP Contact Sheet", async () => {
    const dir = createTempDir();
    const specsDir = path.join(dir, KANON_PATHS.specsDir);
    mkdirSync(specsDir, { recursive: true });
    writeFileSync(
      path.join(specsDir, "workbench.json"),
      JSON.stringify({
        id: "workbench",
        title: "SQL Workbench",
        surface: "mobile-app",
        reuseMap: [{ region: "main", action: "reuse", component: "List", variants: [] }],
        stateMatrix: [
          { state: "ready", primitive: "List", behavior: "Shows items" },
          { state: "empty", primitive: "EmptyState", behavior: "Shows empty state" },
        ],
      }),
      "utf8",
    );

    const observedContexts: PlaywrightContextOptions[] = [];
    const observedGotoOpts: Array<{ url: string; waitUntil?: string | undefined }> = [];
    const observedThemeScripts: string[] = [];

    const mockDriver: PlaywrightDriverLike = {
      async launchChromium() {
        return {
          async newContext(ctxOpts) {
            observedContexts.push(ctxOpts ?? {});
            const vw = ctxOpts?.viewport?.width ?? 390;
            const vh = ctxOpts?.viewport?.height ?? 844;
            return {
              async newPage() {
                return {
                  async goto(url, opts) {
                    observedGotoOpts.push({ url, waitUntil: opts?.waitUntil });
                  },
                  async evaluate<T>(script: string): Promise<T> {
                    if (script !== BROWSER_DOM_SNAPSHOT_SCRIPT) {
                      observedThemeScripts.push(script);
                      return undefined as T;
                    }
                    const clean: DomGeometrySnapshot = {
                      viewportWidth: vw,
                      viewportHeight: vh,
                      docScrollWidth: vw,
                      docScrollHeight: vh,
                      controls: [
                        { selector: "button#sync", width: 88, height: 48, isTopmostAtCenter: true },
                      ],
                      clippedPanes: [],
                      textNodes: [
                        {
                          selector: "span.title",
                          textPreview: "Mobile Workbench",
                          fgRgba: [245, 245, 247, 1],
                          bgRgba: [18, 18, 21, 1],
                          fontSizePx: 14,
                          fontWeight: 600,
                        },
                      ],
                      functionalAreaRatio: 0.68,
                      landmarks: ["banner", "navigation", "main", "contentinfo"],
                    };
                    return clean as T;
                  },
                  async screenshot() {
                    return Buffer.from("fake-png-bytes");
                  },
                  async close() {},
                };
              },
              async close() {},
            };
          },
          async close() {},
        };
      },
    };

    const report = await verifyLiveSurface({
      url: "https://staging.example.com",
      allowRemoteUrl: true,
      cwd: dir,
      workspaceRoot: dir,
      config: KanonConfigSchema.parse({ surface: "mobile-app" }),
      viewId: "workbench",
      playwrightDriver: mockDriver,
      sharpFactory: mockSharp,
    });

    expect(report.passed).toBe(true);
    // 2 mobile viewports x 2 themes x 2 spec states = 8 isolated contexts
    expect(report.cellsEvaluated).toBe(8);
    expect(observedContexts).toHaveLength(8);
    expect(observedContexts.every((c) => c.isMobile === true && c.hasTouch === true)).toBe(true);
    expect(observedContexts.some((c) => c.colorScheme === "light")).toBe(true);
    expect(observedContexts.some((c) => c.colorScheme === "dark")).toBe(true);
    expect(observedGotoOpts.every((g) => g.waitUntil === "load")).toBe(true);
    expect(observedGotoOpts.some((g) => g.url.includes("__kanon_state=empty"))).toBe(true);
    expect(observedThemeScripts.every((s) => s.includes("requestAnimationFrame"))).toBe(true);
    expect(observedThemeScripts.some((s) => s.includes('setAttribute("data-theme", "dark")'))).toBe(
      true,
    );
    expect(report.violations).toEqual([]);
    expect(report.contactSheetPath).toBe(
      path.join(dir, KANON_PATHS.verifyDir, "workbench-sheet.webp"),
    );
    expect(existsSync(report.contactSheetPath!)).toBe(true);
  });

  it("resolves playwright-core from target cwd and hints playwright install when Chromium binary is missing", async () => {
    const dir = createTempDir();
    const fakePkgDir = path.join(dir, "node_modules", "playwright-core");
    mkdirSync(fakePkgDir, { recursive: true });
    writeFileSync(
      path.join(fakePkgDir, "package.json"),
      JSON.stringify({ name: "playwright-core", version: "1.50.0", main: "index.cjs" }),
      "utf8",
    );
    writeFileSync(
      path.join(fakePkgDir, "index.cjs"),
      `module.exports = {
        chromium: {
          async launch() {
            throw new Error("browserType.launch: Executable doesn't exist at /tmp/chromium");
          },
        },
      };`,
      "utf8",
    );

    let caught: unknown;
    try {
      await verifyLiveSurface({
        url: "http://127.0.0.1:4173",
        cwd: dir,
        config: KanonConfigSchema.parse({ surface: "desktop-app" }),
        sharpFactory: mockSharp,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(KanonError);
    const kanonErr = caught as KanonError;
    expect(kanonErr.code).toBe("KANON_VERIFIER_NOT_INSTALLED");
    expect(kanonErr.hint).toContain("npx playwright-core install chromium");
    expect(kanonErr.cause).toBeInstanceOf(Error);
  });
});
