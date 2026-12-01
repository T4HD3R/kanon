/**
 * Built-in Tailwind CSS v4 default theme snapshot and utility-to-theme classifier.
 *
 * Used both as a fallback when `node_modules/tailwindcss/theme.css` is not installed
 * and for provable `kanon/undefined-utility` & `inspect <token>` utility lookup.
 */

const TAILWIND_COLOR_PALETTES = [
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
] as const;

const TAILWIND_COLOR_SHADES = [
  "50",
  "100",
  "200",
  "300",
  "400",
  "500",
  "600",
  "700",
  "800",
  "900",
  "950",
] as const;

const TAILWIND_TEXT_SIZES = [
  "xs",
  "sm",
  "base",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
  "8xl",
  "9xl",
] as const;

const TAILWIND_FONT_WEIGHTS = [
  "thin",
  "extralight",
  "light",
  "normal",
  "medium",
  "semibold",
  "bold",
  "extrabold",
  "black",
] as const;

const TAILWIND_TRACKINGS = ["tighter", "tight", "normal", "wide", "wider", "widest"] as const;
const TAILWIND_LEADINGS = ["tight", "snug", "normal", "relaxed", "loose"] as const;
const TAILWIND_RADII = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"] as const;
const TAILWIND_SHADOWS = ["2xs", "xs", "sm", "md", "lg", "xl", "2xl"] as const;
const TAILWIND_INSET_SHADOWS = ["2xs", "xs", "sm"] as const;
const TAILWIND_DROP_SHADOWS = ["xs", "sm", "md", "lg", "xl", "2xl"] as const;
const TAILWIND_TEXT_SHADOWS = ["2xs", "xs", "sm", "md", "lg"] as const;
const TAILWIND_BLURS = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl"] as const;
const TAILWIND_PERSPECTIVES = ["dramatic", "near", "normal", "midrange", "distant"] as const;
const TAILWIND_BREAKPOINTS = ["sm", "md", "lg", "xl", "2xl"] as const;
const TAILWIND_CONTAINERS = [
  "3xs",
  "2xs",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
] as const;
const TAILWIND_EASES = ["in", "out", "in-out"] as const;
const TAILWIND_ANIMATES = ["spin", "ping", "pulse", "bounce"] as const;

function buildDefaultTailwindV4Tokens(): Set<string> {
  const tokens = new Set<string>([
    "--spacing",
    "--color-black",
    "--color-white",
    "--font-sans",
    "--font-serif",
    "--font-mono",
    "--aspect-video",
    "--default-font-family",
    "--default-mono-font-family",
    "--default-font-feature-settings",
    "--default-font-variation-settings",
    "--default-mono-font-feature-settings",
    "--default-mono-font-variation-settings",
    "--default-transition-duration",
    "--default-transition-timing-function",
  ]);

  for (const palette of TAILWIND_COLOR_PALETTES) {
    for (const shade of TAILWIND_COLOR_SHADES) {
      tokens.add(`--color-${palette}-${shade}`);
    }
  }
  for (const size of TAILWIND_TEXT_SIZES) {
    tokens.add(`--text-${size}`);
    tokens.add(`--text-${size}--line-height`);
  }
  for (const weight of TAILWIND_FONT_WEIGHTS) {
    tokens.add(`--font-weight-${weight}`);
  }
  for (const t of TAILWIND_TRACKINGS) {
    tokens.add(`--tracking-${t}`);
  }
  for (const l of TAILWIND_LEADINGS) {
    tokens.add(`--leading-${l}`);
  }
  for (const r of TAILWIND_RADII) {
    tokens.add(`--radius-${r}`);
  }
  for (const s of TAILWIND_SHADOWS) {
    tokens.add(`--shadow-${s}`);
  }
  for (const s of TAILWIND_INSET_SHADOWS) {
    tokens.add(`--inset-shadow-${s}`);
  }
  for (const s of TAILWIND_DROP_SHADOWS) {
    tokens.add(`--drop-shadow-${s}`);
  }
  for (const s of TAILWIND_TEXT_SHADOWS) {
    tokens.add(`--text-shadow-${s}`);
  }
  for (const b of TAILWIND_BLURS) {
    tokens.add(`--blur-${b}`);
  }
  for (const p of TAILWIND_PERSPECTIVES) {
    tokens.add(`--perspective-${p}`);
  }
  for (const bp of TAILWIND_BREAKPOINTS) {
    tokens.add(`--breakpoint-${bp}`);
  }
  for (const c of TAILWIND_CONTAINERS) {
    tokens.add(`--container-${c}`);
  }
  for (const e of TAILWIND_EASES) {
    tokens.add(`--ease-${e}`);
  }
  for (const a of TAILWIND_ANIMATES) {
    tokens.add(`--animate-${a}`);
  }

  return tokens;
}

export const TAILWIND_V4_DEFAULT_THEME_TOKENS: ReadonlySet<string> = buildDefaultTailwindV4Tokens();

// Canonical Tailwind v4 theme namespaces ordered longest-first so resetting `--font-*`
// never clears `--font-weight-*` and resetting `--text-*` never clears `--text-shadow-*`.
const CANONICAL_THEME_NAMESPACES = [
  "--default-mono-font-variation-settings",
  "--default-mono-font-feature-settings",
  "--default-font-variation-settings",
  "--default-font-feature-settings",
  "--default-transition-timing-function",
  "--default-transition-duration",
  "--default-mono-font-family",
  "--default-font-family",
  "--inset-shadow-",
  "--drop-shadow-",
  "--text-shadow-",
  "--font-weight-",
  "--perspective-",
  "--breakpoint-",
  "--container-",
  "--tracking-",
  "--leading-",
  "--animate-",
  "--spacing-",
  "--aspect-",
  "--radius-",
  "--shadow-",
  "--color-",
  "--font-",
  "--text-",
  "--blur-",
  "--ease-",
] as const;

function getCanonicalThemeNamespace(token: string): string | undefined {
  if (token === "--spacing") {
    return "--spacing-";
  }
  for (const ns of CANONICAL_THEME_NAMESPACES) {
    if (token === ns || token.startsWith(ns)) {
      return ns;
    }
  }
  return undefined;
}

/**
 * Checks whether a theme custom property is cleared by an `@theme { --<ns>-*: initial; }` reset
 * without letting shorter namespaces (`--font-`, `--text-`, `--shadow-`) bleed into distinct
 * longer namespaces (`--font-weight-`, `--text-shadow-`, `--inset-shadow-`).
 */
export function isTokenResetByNamespaces(
  token: string,
  resetNamespaces: ReadonlySet<string>,
): boolean {
  if (resetNamespaces.size === 0) {
    return false;
  }
  if (resetNamespaces.has("--")) {
    return true;
  }
  const canonicalNs = getCanonicalThemeNamespace(token);
  for (const prefix of resetNamespaces) {
    if (canonicalNs !== undefined) {
      if (prefix === canonicalNs) {
        return true;
      }
      // Sub-namespace reset within the same canonical namespace (e.g. `--color-red-*: initial`)
      if (prefix.startsWith(canonicalNs) && token.startsWith(prefix)) {
        return true;
      }
    } else if (token.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the active Tailwind v4 theme token set after applying wildcard namespace resets
 * (`--<ns>-*: initial`) and single-token resets (`--color-blue-500: initial`).
 */
export function filterThemeTokensWithResets(
  baseThemeTokens: ReadonlySet<string>,
  resetNamespaces: ReadonlySet<string>,
  resetTokens?: ReadonlySet<string>,
): Set<string> {
  if (resetNamespaces.size === 0 && (!resetTokens || resetTokens.size === 0)) {
    return new Set(baseThemeTokens);
  }
  const filtered = new Set<string>();
  for (const token of baseThemeTokens) {
    if (resetTokens?.has(token)) {
      continue;
    }
    if (!isTokenResetByNamespaces(token, resetNamespaces)) {
      filtered.add(token);
    }
  }
  return filtered;
}

const COLOR_KEYWORDS = new Set(["inherit", "current", "transparent", "black", "white"]);

const TEXT_BUILTIN_UTILITIES = new Set([
  "left",
  "center",
  "right",
  "justify",
  "start",
  "end",
  "wrap",
  "nowrap",
  "balance",
  "pretty",
  "ellipsis",
  "clip",
  "shadow",
  "shadow-none",
  "shadow-initial",
  "shadow-inherit",
  "shadow-current",
  "shadow-transparent",
  ...COLOR_KEYWORDS,
]);

const BG_BUILTIN_UTILITIES = new Set([
  "none",
  "fixed",
  "local",
  "scroll",
  "auto",
  "cover",
  "contain",
  "bottom",
  "bottom-left",
  "bottom-right",
  "center",
  "left",
  "left-bottom",
  "left-top",
  "right",
  "right-bottom",
  "right-top",
  "top",
  "top-left",
  "top-right",
  "repeat",
  "no-repeat",
  "repeat-x",
  "repeat-y",
  "repeat-round",
  "repeat-space",
  "clip-border",
  "clip-padding",
  "clip-content",
  "clip-text",
  "origin-border",
  "origin-padding",
  "origin-content",
  "blend-normal",
  "blend-multiply",
  "blend-screen",
  "blend-overlay",
  "blend-darken",
  "blend-lighten",
  "blend-color-dodge",
  "blend-color-burn",
  "blend-hard-light",
  "blend-soft-light",
  "blend-difference",
  "blend-exclusion",
  "blend-hue",
  "blend-saturation",
  "blend-color",
  "blend-luminosity",
  "blend-plus-darker",
  "blend-plus-lighter",
  "gradient-to-t",
  "gradient-to-tr",
  "gradient-to-r",
  "gradient-to-br",
  "gradient-to-b",
  "gradient-to-bl",
  "gradient-to-l",
  "gradient-to-tl",
  "linear-to-t",
  "linear-to-tr",
  "linear-to-r",
  "linear-to-br",
  "linear-to-b",
  "linear-to-bl",
  "linear-to-l",
  "linear-to-tl",
  "radial",
  "conic",
  ...COLOR_KEYWORDS,
]);

const FONT_BUILTIN_UTILITIES = new Set([
  "stretch-normal",
  "stretch-ultra-condensed",
  "stretch-extra-condensed",
  "stretch-condensed",
  "stretch-semi-condensed",
  "stretch-semi-expanded",
  "stretch-expanded",
  "stretch-extra-expanded",
  "stretch-ultra-expanded",
]);

const ROUNDED_DIRECTIONS = new Set([
  "t",
  "r",
  "b",
  "l",
  "s",
  "e",
  "ss",
  "se",
  "ee",
  "es",
  "tl",
  "tr",
  "br",
  "bl",
]);
const ROUNDED_BUILTIN_VALUES = new Set(["none", "full", "inherit", "initial"]);

const SHADOW_BUILTIN_UTILITIES = new Set(["none", "initial", ...COLOR_KEYWORDS]);

// Ordered longest-first per prefix family so `border-t-*`, `ring-offset-*`, and `inset-shadow-*`
// are matched before shorter prefixes (`border`, `ring`, `shadow`).
const COLOR_UTILITY_PREFIXES = [
  "bg",
  "text",
  "border-x",
  "border-y",
  "border-t",
  "border-r",
  "border-b",
  "border-l",
  "border-s",
  "border-e",
  "border",
  "ring-offset",
  "ring",
  "outline",
  "fill",
  "stroke",
  "from",
  "via",
  "to",
  "decoration",
  "accent",
  "caret",
  "divide",
  "inset-shadow",
  "shadow",
  "placeholder",
] as const;

/**
 * Strips Tailwind variant prefixes (bracket-aware so `data-[state=open]:` stays intact),
 * leading/trailing important `!`, and returns the core utility name.
 */
function stripTailwindVariants(rawToken: string): string {
  let depthBracket = 0;
  let depthParen = 0;
  let lastColon = -1;
  for (let i = 0; i < rawToken.length; i += 1) {
    const ch = rawToken[i];
    if (ch === "[") {
      depthBracket += 1;
    } else if (ch === "]") {
      depthBracket = Math.max(0, depthBracket - 1);
    } else if (ch === "(") {
      depthParen += 1;
    } else if (ch === ")") {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === ":" && depthBracket === 0 && depthParen === 0) {
      lastColon = i;
    }
  }
  let core = lastColon >= 0 ? rawToken.slice(lastColon + 1) : rawToken;
  if (core.startsWith("!")) {
    core = core.slice(1);
  }
  if (core.endsWith("!")) {
    core = core.slice(0, -1);
  }
  return core;
}

/**
 * Strips an opacity or line-height modifier (e.g. `bg-primary/50`, `text-sm/6`, `bg-card/[0.8]`).
 */
function stripUtilityModifier(coreUtility: string): string {
  const slashIdx = coreUtility.lastIndexOf("/");
  if (slashIdx <= 0) {
    return coreUtility;
  }
  const mod = coreUtility.slice(slashIdx + 1);
  if (
    /^(?:\d+(?:\.\d+)?|\[[^\]]+\]|\(--[a-zA-Z0-9_-]+\)|none|tight|snug|normal|relaxed|loose)$/.test(
      mod,
    )
  ) {
    return coreUtility.slice(0, slashIdx);
  }
  return coreUtility;
}

export interface UtilityThemeCheckResult {
  utility: string;
  namespace: string;
  expectedToken: string;
  /** Candidate theme tokens that would satisfy this utility (e.g. `--text-caption` or `--color-caption`). */
  candidateTokens: string[];
}

/**
 * Checks whether a Tailwind class token references a theme-namespaced utility whose backing
 * `@theme` custom property is missing from both Tailwind's default theme and the project's CSS graph.
 *
 * Returns `undefined` when the utility is valid, built-in, arbitrary, or non-theme.
 */
export function checkUndefinedThemeUtility(
  rawClassToken: string,
  effectiveThemeTokens: ReadonlySet<string>,
  knownCssClasses: ReadonlySet<string>,
  knownUtilityPrefixes?: ReadonlySet<string>,
): UtilityThemeCheckResult | undefined {
  const coreWithMod = stripTailwindVariants(rawClassToken);
  if (!coreWithMod || coreWithMod.startsWith("-") || coreWithMod.includes("${")) {
    return undefined;
  }

  // Strip opacity/line-height modifiers first so `bg-missing/[0.8]` or `text-foo/(--lh)`
  // can still be checked instead of bailing out early on `[` / `(` inside the modifier.
  const core = stripUtilityModifier(coreWithMod);
  if (!core || core.includes("[") || core.includes("(") || core.includes("${")) {
    return undefined;
  }

  if (knownCssClasses.has(core) || knownCssClasses.has(coreWithMod)) {
    return undefined;
  }
  if (knownUtilityPrefixes) {
    for (const prefix of knownUtilityPrefixes) {
      if (core.startsWith(prefix)) {
        return undefined;
      }
    }
  }

  // Only inspect complete lowercase kebab-case utility values (no trailing hyphen) to avoid
  // false positives on non-TW strings or template-literal fragments like `bg-chart-${i}`.
  const validValue = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

  if (core.startsWith("text-")) {
    const val = core.slice("text-".length);
    if (!validValue.test(val) || TEXT_BUILTIN_UTILITIES.has(val)) {
      return undefined;
    }
    if (val.startsWith("shadow-")) {
      const shVal = val.slice("shadow-".length);
      if (
        effectiveThemeTokens.has(`--text-shadow-${shVal}`) ||
        effectiveThemeTokens.has(`--color-${shVal}`)
      ) {
        return undefined;
      }
      return {
        utility: core,
        namespace: "text-shadow",
        expectedToken: `--text-shadow-${shVal}`,
        candidateTokens: [`--text-shadow-${shVal}`, `--color-${shVal}`],
      };
    }
    if (effectiveThemeTokens.has(`--text-${val}`) || effectiveThemeTokens.has(`--color-${val}`)) {
      return undefined;
    }
    return {
      utility: core,
      namespace: "text",
      expectedToken: `--text-${val}`,
      candidateTokens: [`--text-${val}`, `--color-${val}`],
    };
  }

  if (core.startsWith("bg-")) {
    const val = core.slice("bg-".length);
    if (!validValue.test(val) || BG_BUILTIN_UTILITIES.has(val)) {
      return undefined;
    }
    // Tailwind v4 angled gradients (`bg-linear-45`, `bg-conic-180`) and `bg-linear-to-*` / `bg-radial-*`
    if (/^(?:linear|conic)-\d+$/.test(val) || /^(?:linear|radial|conic)-/.test(val)) {
      return undefined;
    }
    if (
      effectiveThemeTokens.has(`--color-${val}`) ||
      effectiveThemeTokens.has(`--background-image-${val}`)
    ) {
      return undefined;
    }
    return {
      utility: core,
      namespace: "bg",
      expectedToken: `--color-${val}`,
      candidateTokens: [`--color-${val}`],
    };
  }

  if (core.startsWith("font-")) {
    const val = core.slice("font-".length);
    if (!validValue.test(val) || FONT_BUILTIN_UTILITIES.has(val)) {
      return undefined;
    }
    if (
      effectiveThemeTokens.has(`--font-${val}`) ||
      effectiveThemeTokens.has(`--font-weight-${val}`)
    ) {
      return undefined;
    }
    return {
      utility: core,
      namespace: "font",
      expectedToken: `--font-${val}`,
      candidateTokens: [`--font-${val}`, `--font-weight-${val}`],
    };
  }

  if (core.startsWith("rounded-")) {
    const rest = core.slice("rounded-".length);
    if (!validValue.test(rest)) {
      return undefined;
    }
    if (ROUNDED_DIRECTIONS.has(rest) || ROUNDED_BUILTIN_VALUES.has(rest)) {
      return undefined;
    }
    let val = rest;
    const dashIdx = rest.indexOf("-");
    if (dashIdx > 0 && ROUNDED_DIRECTIONS.has(rest.slice(0, dashIdx))) {
      val = rest.slice(dashIdx + 1);
      if (ROUNDED_BUILTIN_VALUES.has(val)) {
        return undefined;
      }
    }
    if (!validValue.test(val) || effectiveThemeTokens.has(`--radius-${val}`)) {
      return undefined;
    }
    return {
      utility: core,
      namespace: "rounded",
      expectedToken: `--radius-${val}`,
      candidateTokens: [`--radius-${val}`],
    };
  }

  if (core.startsWith("shadow-")) {
    const val = core.slice("shadow-".length);
    if (!validValue.test(val) || SHADOW_BUILTIN_UTILITIES.has(val)) {
      return undefined;
    }
    if (effectiveThemeTokens.has(`--shadow-${val}`) || effectiveThemeTokens.has(`--color-${val}`)) {
      return undefined;
    }
    return {
      utility: core,
      namespace: "shadow",
      expectedToken: `--shadow-${val}`,
      candidateTokens: [`--shadow-${val}`, `--color-${val}`],
    };
  }

  return undefined;
}

/**
 * Resolves the backing CSS `@theme` token(s) referenced by a Tailwind utility class
 * (e.g. `bg-primary` -> `--color-primary`, `text-sm` -> `--text-sm`, `rounded-lg` -> `--radius-lg`).
 * Used by `kanon inspect <token>` to report utility usages.
 */
export function resolveUtilityThemeTokens(
  rawClassToken: string,
  definedThemeTokens: ReadonlySet<string>,
): { utility: string; themeTokens: string[] } | undefined {
  const coreWithMod = stripTailwindVariants(rawClassToken);
  if (!coreWithMod) {
    return undefined;
  }
  const core = stripUtilityModifier(coreWithMod);
  if (!core || core.includes("[") || core.includes("(")) {
    return undefined;
  }
  const matched: string[] = [];

  for (const prefix of COLOR_UTILITY_PREFIXES) {
    if (core.startsWith(`${prefix}-`)) {
      const val = core.slice(prefix.length + 1);
      const colorTok = `--color-${val}`;
      if (definedThemeTokens.has(colorTok)) {
        matched.push(colorTok);
      }
      if (prefix === "text" && definedThemeTokens.has(`--text-${val}`)) {
        matched.push(`--text-${val}`);
      }
      if (prefix === "shadow" && definedThemeTokens.has(`--shadow-${val}`)) {
        matched.push(`--shadow-${val}`);
      }
      if (prefix === "inset-shadow" && definedThemeTokens.has(`--inset-shadow-${val}`)) {
        matched.push(`--inset-shadow-${val}`);
      }
      break;
    }
  }

  if (matched.length === 0 && core.startsWith("font-")) {
    const val = core.slice("font-".length);
    if (definedThemeTokens.has(`--font-${val}`)) {
      matched.push(`--font-${val}`);
    } else if (definedThemeTokens.has(`--font-weight-${val}`)) {
      matched.push(`--font-weight-${val}`);
    }
  } else if (matched.length === 0 && core.startsWith("rounded-")) {
    const rest = core.slice("rounded-".length);
    let val = rest;
    const dashIdx = rest.indexOf("-");
    if (dashIdx > 0 && ROUNDED_DIRECTIONS.has(rest.slice(0, dashIdx))) {
      val = rest.slice(dashIdx + 1);
    }
    if (definedThemeTokens.has(`--radius-${val}`)) {
      matched.push(`--radius-${val}`);
    }
  }

  if (matched.length === 0) {
    return undefined;
  }
  return { utility: core, themeTokens: [...new Set(matched)] };
}
