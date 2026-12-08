import type {
  FacadeControlFindingRecord,
  NestedCardFindingRecord,
  OpticalRadiusFindingRecord,
  PrimitiveDialect,
  PrimitiveMismatchFindingRecord,
  PrimitiveRecord,
  SlopClicheFindingRecord,
  SourceLocation,
  TopologyFindingRecord,
  TypographicEntropyFindingRecord,
} from "@kanon-ui/core";
import { type InlineIgnoreMap, isRuleIgnoredAtLine } from "./ignore.js";
import { offsetToLine, spanToLocation } from "./line-index.js";

const FONT_SIZE_UTILITIES = new Set([
  "text-2xs",
  "text-xs",
  "text-sm",
  "text-base",
  "text-lg",
  "text-xl",
  "text-2xl",
  "text-3xl",
  "text-4xl",
  "text-5xl",
  "text-6xl",
  "text-7xl",
  "text-8xl",
  "text-9xl",
]);

const HERO_VERTICAL_PADDING = new Set([
  "py-16",
  "py-20",
  "py-24",
  "py-28",
  "py-32",
  "py-36",
  "py-40",
  "my-16",
  "my-20",
  "my-24",
  "pt-20",
  "pt-24",
  "pt-28",
  "pt-32",
]);

const HERO_DISPLAY_SIZES = new Set(["text-4xl", "text-5xl", "text-6xl", "text-7xl", "text-8xl"]);

const TRIGGER_COMPONENT_NAMES = new Set([
  "DialogTrigger",
  "DialogClose",
  "DropdownMenuTrigger",
  "PopoverTrigger",
  "TooltipTrigger",
  "SheetTrigger",
  "SheetClose",
  "AlertDialogTrigger",
  "AlertDialogAction",
  "AlertDialogCancel",
  "DrawerTrigger",
  "DrawerClose",
  "MenuTrigger",
  "MenubarTrigger",
  "ContextMenuTrigger",
  "CollapsibleTrigger",
  "AccordionTrigger",
  "SelectTrigger",
  "HoverCardTrigger",
  "a",
  "Link",
  "Form",
]);

function isTriggerOrNavWrapperTag(tagName: string): boolean {
  if (TRIGGER_COMPONENT_NAMES.has(tagName)) {
    return true;
  }
  return /\.(?:Trigger|Close|Action|Cancel)$/.test(tagName);
}

const FLOATING_OVERLAY_COMPONENTS = new Set([
  "DialogContent",
  "DialogPopup",
  "PopoverContent",
  "PopoverPopup",
  "DropdownMenuContent",
  "MenuPopup",
  "TooltipContent",
  "TooltipPopup",
  "SheetContent",
  "AlertDialogContent",
  "AlertDialogPopup",
  "SelectContent",
  "SelectPopup",
  "MenubarContent",
  "ContextMenuContent",
  "HoverCardContent",
  "PreviewCardPopup",
  "CommandDialog",
  "Toast",
  "ToastRoot",
]);

function isFloatingOverlayTag(tagName: string): boolean {
  if (FLOATING_OVERLAY_COMPONENTS.has(tagName)) {
    return true;
  }
  return /\.(?:Popup|Content)$/.test(tagName);
}

const CHROME_EMOJI_CONTAINERS = new Set([
  "Button",
  "button",
  "TabsTrigger",
  "TabsTab",
  "MenubarTrigger",
  "DropdownMenuItem",
  "SidebarMenuButton",
  "nav",
]);

const ALLOWED_UI_SYMBOLS = new Set([
  "⌘",
  "⌥",
  "⇧",
  "⌃",
  "↵",
  "⇥",
  "⌫",
  "→",
  "←",
  "↑",
  "↓",
  "↔",
  "↕",
  "↗",
  "↘",
  "✓",
  "✔",
  "✕",
  "✖",
  "×",
  "•",
  "·",
  "©",
  "®",
  "™",
]);

const PADDING_PX_BY_CLASS: Readonly<Record<string, number>> = {
  "p-1": 4,
  "p-1.5": 6,
  "p-2": 8,
  "p-2.5": 10,
  "p-3": 12,
  "p-3.5": 14,
  "p-4": 16,
  "p-5": 20,
  "p-6": 24,
  "p-7": 28,
  "p-8": 32,
  "p-10": 40,
  "p-12": 48,
};

const RADIUS_PX_BY_CLASS: Readonly<Record<string, number>> = {
  "rounded-xs": 2,
  "rounded-sm": 4,
  rounded: 6,
  "rounded-md": 6,
  "rounded-lg": 8,
  "rounded-xl": 12,
  "rounded-2xl": 16,
  "rounded-3xl": 24,
  "rounded-4xl": 32,
};

const NON_OPTICAL_RADIUS_CHILD_TAGS = new Set([
  "button",
  "Button",
  "input",
  "Input",
  "Badge",
  "Avatar",
  "Switch",
  "Checkbox",
  "Slider",
  "Progress",
  "span",
  "img",
  "svg",
]);

const NUMERIC_METRIC_WORDS = new Set([
  "price",
  "amount",
  "total",
  "revenue",
  "balance",
  "latency",
  "duration",
  "percent",
  "pct",
  "rate",
  "score",
  "count",
  "metric",
  "delta",
  "cost",
  "mrr",
  "arr",
  "fps",
  "bps",
  "ms",
]);

/**
 * Splits camelCase / snake_case / kebab-case identifiers on word boundaries and checks the last
 * whole word so `row.items`, `row.account`, `row.teams`, `row.params` never false-positive on `ms`/`count`.
 */
function isNumericMetricIdentifier(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_-]+/)
    .filter((w) => w.length > 0);
  const last = words.at(-1);
  return last !== undefined && NUMERIC_METRIC_WORDS.has(last);
}

const NUMERIC_CALL_REGEX = /\.(?:toFixed|toLocaleString|toPrecision)\s*\(|Intl\.NumberFormat/;
const NUMERIC_LITERAL_METRIC_REGEX =
  /(?:^\s*[$€£¥]\s*\d[\d,.]*\s*[kKmMbB%]?\s*$|^\s*[+-]?\d+(?:,\d{3})+(?:\.\d+)?\s*%?\s*$|^\s*[+-]?\d+\.\d+\s*(?:%|ms|s|fps|MB|GB)\s*$)/;

const EXTENDED_PICTOGRAPHIC_REGEX = /\p{Extended_Pictographic}/gu;

export function detectPrimitiveDialectFromImports(
  rawImports: ReadonlyArray<{ spec: string; names: readonly string[] }>,
): PrimitiveDialect {
  for (const imp of rawImports) {
    if (imp.spec.startsWith("@base-ui-components/react") || imp.spec.startsWith("@base-ui/react")) {
      return "base-ui";
    }
    if (imp.spec.startsWith("@radix-ui/") || imp.spec === "radix-ui") {
      return "radix";
    }
  }
  return "plain";
}

export function extractComponentPropSlots(program: unknown): string[] {
  const slots = new Set<string>();
  const prog = program as { body?: Array<Record<string, unknown>> };
  if (!Array.isArray(prog.body)) {
    return [];
  }

  const collectMembers = (members: Array<Record<string, unknown>>): void => {
    for (const member of members) {
      if (member["type"] === "TSPropertySignature") {
        const key = member["key"] as { type?: string; name?: string } | undefined;
        if (
          key?.type === "Identifier" &&
          typeof key.name === "string" &&
          key.name !== "className"
        ) {
          slots.add(key.name);
        }
      }
    }
  };

  const collectFromTsInterfaceOrType = (node: Record<string, unknown>): void => {
    if (node["type"] === "TSInterfaceDeclaration") {
      const id = node["id"] as { name?: string } | undefined;
      if (!id?.name || !id.name.endsWith("Props")) {
        return;
      }
      const body = node["body"] as { body?: Array<Record<string, unknown>> } | undefined;
      collectMembers(body?.body ?? []);
    } else if (node["type"] === "TSTypeAliasDeclaration") {
      const id = node["id"] as { name?: string } | undefined;
      if (!id?.name || !id.name.endsWith("Props")) {
        return;
      }
      const ann = node["typeAnnotation"] as Record<string, unknown> | undefined;
      if (ann?.["type"] === "TSTypeLiteral" && Array.isArray(ann["members"])) {
        collectMembers(ann["members"] as Array<Record<string, unknown>>);
      } else if (ann?.["type"] === "TSIntersectionType" && Array.isArray(ann["types"])) {
        for (const t of ann["types"] as Array<Record<string, unknown>>) {
          if (t["type"] === "TSTypeLiteral" && Array.isArray(t["members"])) {
            collectMembers(t["members"] as Array<Record<string, unknown>>);
          }
        }
      }
    }
  };

  // Prefer compound AppShell slot exports (`Object.assign(Root, { Titlebar, Body, ... })`) when present
  const compoundSlots = new Set<string>();
  const collectObjectAssignSlots = (node: unknown): void => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) collectObjectAssignSlots(item);
      return;
    }
    const ast = node as Record<string, unknown>;
    if (ast["type"] === "CallExpression") {
      const callee = ast["callee"] as Record<string, unknown> | undefined;
      const obj = callee?.["object"] as { name?: string } | undefined;
      const prop = callee?.["property"] as { name?: string } | undefined;
      const args = ast["arguments"];
      if (
        callee?.["type"] === "MemberExpression" &&
        obj?.name === "Object" &&
        prop?.name === "assign" &&
        Array.isArray(args) &&
        args[1] &&
        typeof args[1] === "object"
      ) {
        const slotObj = args[1] as { type?: string; properties?: Array<Record<string, unknown>> };
        if (slotObj.type === "ObjectExpression" && Array.isArray(slotObj.properties)) {
          for (const p of slotObj.properties) {
            const key = p["key"] as { type?: string; name?: string; value?: unknown } | undefined;
            const slotName =
              key?.type === "Identifier"
                ? key.name
                : key?.type === "Literal" && typeof key.value === "string"
                  ? key.value
                  : undefined;
            if (slotName && /^[A-Z]/.test(slotName)) {
              compoundSlots.add(slotName);
            }
          }
        }
      }
    }
    for (const [k, v] of Object.entries(ast)) {
      if (
        k !== "type" &&
        k !== "start" &&
        k !== "end" &&
        k !== "loc" &&
        v &&
        typeof v === "object"
      ) {
        collectObjectAssignSlots(v);
      }
    }
  };

  collectObjectAssignSlots(prog.body);
  if (compoundSlots.size > 0) {
    return [...compoundSlots].toSorted();
  }

  for (const stmt of prog.body) {
    if (stmt["type"] === "ExportNamedDeclaration" && stmt["declaration"]) {
      collectFromTsInterfaceOrType(stmt["declaration"] as Record<string, unknown>);
    } else {
      collectFromTsInterfaceOrType(stmt);
    }
  }

  return [...slots].toSorted();
}

export interface ImportedSymbolMeta {
  primitiveName: string;
  exportedName: string;
  record: PrimitiveRecord;
}

export interface V2AstAnalysisOptions {
  relPath: string;
  source: string;
  program: unknown;
  lineStarts: readonly number[];
  ignores: InlineIgnoreMap;
  isRouteFile: boolean;
  hasShellImport: boolean;
  importedUiSymbols: ReadonlyMap<string, ImportedSymbolMeta>;
  maxNestedCardDepth: number;
  maxSizesPerComponent?: number | undefined;
}

export interface V2AstAnalysisResult {
  /** Offsets (`start:end`) of raw HTML tags legitimately composed via `asChild` or `render={<.../>}`. */
  exemptShadowTagSpans: Set<string>;
  rawOverlayLocations: SourceLocation[];
  topologyFindings: TopologyFindingRecord[];
  nestedCardFindings: NestedCardFindingRecord[];
  slopClicheFindings: SlopClicheFindingRecord[];
  typographicEntropyFindings: TypographicEntropyFindingRecord[];
  missingTabularNumsLocations: SourceLocation[];
  opticalRadiusFindings: OpticalRadiusFindingRecord[];
  darkShadowLocations: SourceLocation[];
  facadeControlFindings: FacadeControlFindingRecord[];
  primitiveMismatchFindings: PrimitiveMismatchFindingRecord[];
}

function stripVariantPrefixes(token: string): string {
  const idx = token.lastIndexOf(":");
  return idx >= 0 ? token.slice(idx + 1) : token;
}

function unwrapExpr(node: unknown): Record<string, unknown> | undefined {
  let cur = node as Record<string, unknown> | undefined;
  while (
    cur &&
    typeof cur === "object" &&
    (cur["type"] === "TSAsExpression" ||
      cur["type"] === "TSSatisfiesExpression" ||
      cur["type"] === "TSNonNullExpression" ||
      cur["type"] === "ParenthesizedExpression")
  ) {
    cur = cur["expression"] as Record<string, unknown> | undefined;
  }
  return cur;
}

function collectStaticClassStrings(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") {
    return;
  }
  const ast = node as Record<string, unknown>;
  const type = ast["type"];
  if (type === "Literal" && typeof ast["value"] === "string") {
    for (const part of ast["value"].split(/\s+/)) {
      if (part.length > 0) {
        out.push(part);
      }
    }
    return;
  }
  if (type === "JSXExpressionContainer") {
    collectStaticClassStrings(ast["expression"], out);
    return;
  }
  if (type === "TemplateLiteral" && Array.isArray(ast["quasis"])) {
    for (const q of ast["quasis"] as Array<{ value?: { raw?: string } }>) {
      if (typeof q.value?.raw === "string") {
        for (const part of q.value.raw.split(/\s+/)) {
          if (part.length > 0 && !part.includes("${")) {
            out.push(part);
          }
        }
      }
    }
    if (Array.isArray(ast["expressions"])) {
      for (const expr of ast["expressions"] as unknown[]) {
        collectStaticClassStrings(expr, out);
      }
    }
    return;
  }
  if (type === "CallExpression" && Array.isArray(ast["arguments"])) {
    for (const arg of ast["arguments"] as unknown[]) {
      collectStaticClassStrings(arg, out);
    }
    return;
  }
  if (type === "ArrayExpression" && Array.isArray(ast["elements"])) {
    for (const el of ast["elements"] as unknown[]) {
      collectStaticClassStrings(el, out);
    }
    return;
  }
  if (type === "ConditionalExpression") {
    collectStaticClassStrings(ast["consequent"], out);
    collectStaticClassStrings(ast["alternate"], out);
    return;
  }
  if (type === "LogicalExpression") {
    if (ast["operator"] !== "&&") {
      collectStaticClassStrings(ast["left"], out);
    }
    collectStaticClassStrings(ast["right"], out);
  }
}

function getJsxElementTagName(opening: Record<string, unknown>): string | undefined {
  const nameNode = opening["name"] as Record<string, unknown> | undefined;
  if (!nameNode) {
    return undefined;
  }
  if (nameNode["type"] === "JSXIdentifier" && typeof nameNode["name"] === "string") {
    return nameNode["name"];
  }
  if (nameNode["type"] === "JSXMemberExpression") {
    const obj = nameNode["object"] as { type?: string; name?: string } | undefined;
    const prop = nameNode["property"] as { type?: string; name?: string } | undefined;
    if (obj?.type === "JSXIdentifier" && prop?.type === "JSXIdentifier" && obj.name && prop.name) {
      return `${obj.name}.${prop.name}`;
    }
  }
  return undefined;
}

function getJsxAttributeMap(opening: Record<string, unknown>): {
  attrs: Map<string, Record<string, unknown>>;
  spreads: Array<Record<string, unknown>>;
  hasSpread: boolean;
} {
  const attrs = new Map<string, Record<string, unknown>>();
  const spreads: Array<Record<string, unknown>> = [];
  let hasSpread = false;
  const list = opening["attributes"];
  if (!Array.isArray(list)) {
    return { attrs, spreads, hasSpread };
  }
  for (const raw of list) {
    const attr = raw as Record<string, unknown>;
    if (attr["type"] === "JSXSpreadAttribute") {
      hasSpread = true;
      spreads.push(attr);
      continue;
    }
    if (attr["type"] === "JSXAttribute") {
      const nameNode = attr["name"] as { type?: string; name?: string } | undefined;
      if (nameNode?.type === "JSXIdentifier" && typeof nameNode.name === "string") {
        attrs.set(nameNode.name, attr);
      }
    }
  }
  return { attrs, spreads, hasSpread };
}

function getStaticAttrString(attr: Record<string, unknown> | undefined): string | undefined {
  if (!attr) {
    return undefined;
  }
  const val = attr["value"] as Record<string, unknown> | null | undefined;
  if (!val) {
    return undefined;
  }
  if (val["type"] === "Literal" && typeof val["value"] === "string") {
    return val["value"];
  }
  if (val["type"] === "JSXExpressionContainer") {
    const inner = unwrapExpr(val["expression"]);
    if (inner?.["type"] === "Literal" && typeof inner["value"] === "string") {
      return inner["value"];
    }
  }
  return undefined;
}

function isTruthyBooleanJsxAttr(attr: Record<string, unknown> | undefined): boolean {
  if (!attr) {
    return false;
  }
  const val = attr["value"] as Record<string, unknown> | null | undefined;
  if (val === null || val === undefined) {
    return true; // `<Button asChild>` shorthand
  }
  if (val["type"] === "JSXExpressionContainer") {
    const inner = unwrapExpr(val["expression"]);
    return inner?.["type"] === "Literal" ? inner["value"] === true : true;
  }
  return false;
}

function extractFontSizeToken(rawClass: string): string | undefined {
  // Responsive breakpoint scaling on the same element (`text-4xl sm:text-5xl md:text-6xl`)
  // adapts a single typographic role across viewports rather than mixing distinct roles.
  if (/(?:^|:)(?:(?:min|max)-)?(?:xs|sm|md|lg|xl|2xl|@[a-z0-9-]+):/.test(rawClass)) {
    return undefined;
  }
  const base = stripVariantPrefixes(rawClass).replace(/^!/, "");
  const withoutLeading = base.split("/")[0] ?? base;
  if (FONT_SIZE_UTILITIES.has(withoutLeading)) {
    return withoutLeading;
  }
  if (/^text-\[\d+(?:\.\d+)?(?:px|rem|em)\]$/.test(withoutLeading)) {
    return withoutLeading;
  }
  if (/^text-\(length:--[a-zA-Z0-9_-]+\)$/.test(withoutLeading)) {
    return withoutLeading;
  }
  return undefined;
}

function extractStaticPaddingPx(classes: readonly string[]): number {
  let maxPad = 0;
  let pxPad = 0;
  let pyPad = 0;
  for (const raw of classes) {
    if (raw.includes(":")) {
      continue;
    }
    const direct = PADDING_PX_BY_CLASS[raw];
    if (direct !== undefined && direct > maxPad) {
      maxPad = direct;
    }
    const arb = /^p-\[(\d+)px\]$/.exec(raw);
    if (arb?.[1]) {
      maxPad = Math.max(maxPad, Number(arb[1]));
    }
    const pxMatch = /^px-(\d+)$/.exec(raw);
    if (pxMatch?.[1]) {
      pxPad = Math.max(pxPad, Number(pxMatch[1]) * 4);
    }
    const pyMatch = /^py-(\d+)$/.exec(raw);
    if (pyMatch?.[1]) {
      pyPad = Math.max(pyPad, Number(pyMatch[1]) * 4);
    }
  }
  if (maxPad > 0) {
    return maxPad;
  }
  if (pxPad > 0 && pyPad > 0) {
    return Math.min(pxPad, pyPad);
  }
  return 0;
}

function extractStaticRadiusPx(classes: readonly string[]): {
  radiusPx: number | undefined;
  isPill: boolean;
} {
  let radiusPx: number | undefined;
  let isPill = false;
  for (const raw of classes) {
    if (raw.includes(":")) {
      continue;
    }
    if (raw === "rounded-full") {
      isPill = true;
      continue;
    }
    if (raw === "rounded-none") {
      radiusPx = 0;
      continue;
    }
    const mapped = RADIUS_PX_BY_CLASS[raw];
    if (mapped !== undefined) {
      radiusPx = mapped;
      continue;
    }
    const arb = /^rounded-\[(\d+)px\]$/.exec(raw);
    if (arb?.[1]) {
      radiusPx = Number(arb[1]);
    }
  }
  return { radiusPx, isPill };
}

function isBorderedPaddedBox(
  tagName: string,
  classes: readonly string[],
  attrs: ReadonlyMap<string, Record<string, unknown>>,
): boolean {
  const baseClasses = classes.filter((c) => !c.includes(":"));
  const borderRemoved = baseClasses.includes("border-0") || baseClasses.includes("border-none");
  if (tagName === "Card") {
    return !borderRemoved;
  }
  if (tagName !== "div" && tagName !== "section" && tagName !== "article" && tagName !== "aside") {
    return false;
  }
  if (borderRemoved) {
    return false;
  }
  const role = getStaticAttrString(attrs.get("role"));
  if (role === "combobox" || role === "button" || role === "listbox" || role === "dialog") {
    return false;
  }
  // Require a full-perimeter border utility (`border`, `border-2`, `ring-1`), NOT single-side
  // hairline dividers like `border-b border-zinc-200` (which is the recommended fix for nested cards).
  const hasFullPerimeterBorder = baseClasses.some(
    (c) => c === "border" || c === "border-2" || c === "ring-1",
  );
  if (!hasFullPerimeterBorder) {
    return false;
  }
  const { radiusPx } = extractStaticRadiusPx(classes);
  if (radiusPx === undefined || radiusPx < 6) {
    return false;
  }
  const padPx = extractStaticPaddingPx(classes);
  return padPx >= 12;
}

function isConsoleOrAlertCall(expr: Record<string, unknown> | undefined): boolean {
  if (!expr || expr["type"] !== "CallExpression") {
    return false;
  }
  const callee = expr["callee"] as Record<string, unknown> | undefined;
  if (callee?.["type"] === "Identifier") {
    return callee["name"] === "alert";
  }
  if (callee?.["type"] === "MemberExpression") {
    const obj = callee["object"] as { type?: string; name?: string } | undefined;
    const prop = callee["property"] as { type?: string; name?: string } | undefined;
    if (obj?.type === "Identifier" && obj.name === "console") {
      return true;
    }
    if (obj?.type === "Identifier" && obj.name === "window" && prop?.name === "alert") {
      return true;
    }
  }
  return false;
}

function isPreventDefaultOnlyCall(expr: Record<string, unknown> | undefined): boolean {
  if (!expr || expr["type"] !== "CallExpression") {
    return false;
  }
  const callee = expr["callee"] as Record<string, unknown> | undefined;
  if (callee?.["type"] === "MemberExpression") {
    const prop = callee["property"] as { type?: string; name?: string } | undefined;
    return prop?.name === "preventDefault";
  }
  return false;
}

function classifyInlineHandler(
  attr: Record<string, unknown> | undefined,
  handlerProp: string,
): "noop-handler" | "console-only-handler" | undefined {
  if (!attr) {
    return undefined;
  }
  const val = attr["value"] as Record<string, unknown> | null | undefined;
  if (!val || val["type"] !== "JSXExpressionContainer") {
    return undefined;
  }
  const fn = unwrapExpr(val["expression"]);
  if (!fn || (fn["type"] !== "ArrowFunctionExpression" && fn["type"] !== "FunctionExpression")) {
    return undefined;
  }

  const body = unwrapExpr(fn["body"]);
  if (!body) {
    return undefined;
  }

  // Concise arrow body: `() => undefined`, `() => null`, `() => void 0`, `() => console.log("clicked")`
  // Note: `e.stopPropagation()` on click handlers is legitimate event-bubbling control, whereas
  // an `onSubmit={(e) => e.preventDefault()}` that does nothing else is a dead form stub.
  if (body["type"] !== "BlockStatement") {
    if (
      (body["type"] === "Identifier" && body["name"] === "undefined") ||
      (body["type"] === "Literal" && body["value"] === null) ||
      (body["type"] === "UnaryExpression" && body["operator"] === "void")
    ) {
      return "noop-handler";
    }
    if (handlerProp === "onSubmit" && isPreventDefaultOnlyCall(body)) {
      return "noop-handler";
    }
    if (isConsoleOrAlertCall(body)) {
      return "console-only-handler";
    }
    return undefined;
  }

  const stmts = Array.isArray(body["body"])
    ? (body["body"] as Array<Record<string, unknown>>).filter((s) => s["type"] !== "EmptyStatement")
    : [];
  if (stmts.length === 0) {
    return "noop-handler";
  }

  let sawConsoleOrAlert = false;
  for (const stmt of stmts) {
    if (stmt["type"] === "ReturnStatement" && !stmt["argument"]) {
      continue;
    }
    if (stmt["type"] !== "ExpressionStatement") {
      return undefined;
    }
    const expr = unwrapExpr(stmt["expression"]);
    if (handlerProp === "onSubmit" && isPreventDefaultOnlyCall(expr)) {
      continue;
    }
    if (isConsoleOrAlertCall(expr)) {
      sawConsoleOrAlert = true;
      continue;
    }
    return undefined;
  }

  return sawConsoleOrAlert ? "console-only-handler" : "noop-handler";
}

function hasNonEmptyVisibleJsxChildren(children: readonly unknown[]): boolean {
  for (const raw of children) {
    const child = raw as Record<string, unknown> | null | undefined;
    if (!child || typeof child !== "object") {
      continue;
    }
    if (child["type"] === "JSXText" && typeof child["value"] === "string") {
      if (child["value"].trim().length > 0) {
        return true;
      }
    } else if (child["type"] === "JSXElement" || child["type"] === "JSXFragment") {
      return true;
    } else if (child["type"] === "JSXExpressionContainer") {
      const expr = child["expression"] as Record<string, unknown> | undefined;
      if (expr && expr["type"] !== "JSXEmptyExpression") {
        return true;
      }
    }
  }
  return false;
}

function extractLeadingEmojiPictograph(children: readonly unknown[]): string | undefined {
  for (const raw of children) {
    const child = raw as Record<string, unknown> | null | undefined;
    if (!child || typeof child !== "object") {
      continue;
    }
    if (child["type"] === "JSXText" && typeof child["value"] === "string") {
      const trimmed = child["value"].trim();
      if (trimmed.length === 0) {
        continue;
      }
      for (const match of trimmed.matchAll(EXTENDED_PICTOGRAPHIC_REGEX)) {
        const glyph = match[0];
        if (glyph && !ALLOWED_UI_SYMBOLS.has(glyph)) {
          return glyph;
        }
      }
      return undefined;
    }
    if (child["type"] === "JSXExpressionContainer") {
      const expr = unwrapExpr(child["expression"]);
      if (expr?.["type"] === "Literal" && typeof expr["value"] === "string") {
        for (const match of expr["value"].matchAll(EXTENDED_PICTOGRAPHIC_REGEX)) {
          const glyph = match[0];
          if (glyph && !ALLOWED_UI_SYMBOLS.has(glyph)) {
            return glyph;
          }
        }
      }
    }
  }
  return undefined;
}

function subtreeContainsHeroDisplayAndCenter(
  jsxNode: Record<string, unknown>,
  selfClasses: readonly string[],
): { hasCentered: boolean; displayToken: string | undefined } {
  let hasCentered = selfClasses.some((c) => stripVariantPrefixes(c) === "text-center");
  let displayToken: string | undefined;
  for (const c of selfClasses) {
    const base = stripVariantPrefixes(c);
    if (HERO_DISPLAY_SIZES.has(base)) {
      displayToken = base;
    }
  }

  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || !node || typeof node !== "object") {
      return;
    }
    const ast = node as Record<string, unknown>;
    if (ast["type"] === "JSXElement") {
      const opening = ast["openingElement"] as Record<string, unknown> | undefined;
      if (opening) {
        const { attrs } = getJsxAttributeMap(opening);
        const cls: string[] = [];
        const classAttr = attrs.get("className") ?? attrs.get("class");
        if (classAttr) {
          collectStaticClassStrings(classAttr["value"], cls);
        }
        for (const c of cls) {
          const base = stripVariantPrefixes(c);
          if (base === "text-center" || base === "items-center") {
            hasCentered = true;
          }
          if (!displayToken && HERO_DISPLAY_SIZES.has(base)) {
            displayToken = base;
          }
        }
      }
      const children = ast["children"];
      if (Array.isArray(children)) {
        for (const ch of children) {
          walk(ch, depth + 1);
        }
      }
    }
  };

  const children = jsxNode["children"];
  if (Array.isArray(children)) {
    for (const ch of children) {
      walk(ch, 1);
    }
  }

  return { hasCentered, displayToken };
}

function countTableHeadColumns(jsxNode: Record<string, unknown>): number {
  let thCount = 0;
  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || !node || typeof node !== "object") {
      return;
    }
    const ast = node as Record<string, unknown>;
    if (ast["type"] === "JSXElement") {
      const opening = ast["openingElement"] as Record<string, unknown> | undefined;
      const tag = opening ? getJsxElementTagName(opening) : undefined;
      if (tag && (tag === "th" || tag === "TableHead")) {
        thCount += 1;
        return;
      }
      if (tag && (tag === "tbody" || tag === "TableBody")) {
        return;
      }
      const children = ast["children"];
      if (Array.isArray(children)) {
        for (const ch of children) {
          walk(ch, depth + 1);
        }
      }
    }
  };
  walk(jsxNode, 0);
  return thCount;
}

function countFooterColumnsAndLinks(
  jsxNode: Record<string, unknown>,
  selfClasses: readonly string[],
): { hasMultiColGrid: boolean; linkCount: number; navGroupCount: number } {
  let hasMultiColGrid = selfClasses.some((c) =>
    /^grid-cols-(?:[3-9]|1[0-2])$/.test(stripVariantPrefixes(c)),
  );
  let linkCount = 0;
  let navGroupCount = 0;

  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || !node || typeof node !== "object") {
      return;
    }
    const ast = node as Record<string, unknown>;
    if (ast["type"] === "JSXElement") {
      const opening = ast["openingElement"] as Record<string, unknown> | undefined;
      const tag = opening ? getJsxElementTagName(opening) : undefined;
      if (opening) {
        const { attrs } = getJsxAttributeMap(opening);
        const cls: string[] = [];
        const classAttr = attrs.get("className") ?? attrs.get("class");
        if (classAttr) {
          collectStaticClassStrings(classAttr["value"], cls);
        }
        if (cls.some((c) => /^grid-cols-(?:[3-9]|1[0-2])$/.test(stripVariantPrefixes(c)))) {
          hasMultiColGrid = true;
        }
      }
      if (tag === "a" || tag === "Link") {
        linkCount += 1;
      } else if (tag === "ul" || tag === "nav") {
        navGroupCount += 1;
      }
      const children = ast["children"];
      if (Array.isArray(children)) {
        for (const ch of children) {
          walk(ch, depth + 1);
        }
      }
    }
  };
  walk(jsxNode, 0);
  return { hasMultiColGrid, linkCount, navGroupCount };
}

function childrenLookNumericMetric(
  children: readonly unknown[],
  source: string,
  depth = 0,
): boolean {
  for (const raw of children) {
    const child = raw as Record<string, unknown> | null | undefined;
    if (!child || typeof child !== "object") {
      continue;
    }
    if (child["type"] === "JSXText" && typeof child["value"] === "string") {
      if (NUMERIC_LITERAL_METRIC_REGEX.test(child["value"])) {
        return true;
      }
    } else if (child["type"] === "JSXExpressionContainer") {
      const expr = unwrapExpr(child["expression"]);
      if (!expr) {
        continue;
      }
      const start = typeof expr["start"] === "number" ? expr["start"] : undefined;
      const end = typeof expr["end"] === "number" ? expr["end"] : undefined;
      if (start !== undefined && end !== undefined && end > start) {
        const slice = source.slice(start, Math.min(end, start + 160));
        if (NUMERIC_CALL_REGEX.test(slice)) {
          return true;
        }
      }
      if (expr["type"] === "Identifier" && typeof expr["name"] === "string") {
        if (isNumericMetricIdentifier(expr["name"])) {
          return true;
        }
      } else if (expr["type"] === "MemberExpression") {
        const prop = expr["property"] as { type?: string; name?: string } | undefined;
        if (prop?.type === "Identifier" && prop.name && isNumericMetricIdentifier(prop.name)) {
          return true;
        }
      }
    } else if (depth === 0 && child["type"] === "JSXElement") {
      // Inspect 1-level inline wrapper children such as `<td><span>{row.price}</span></td>`
      const opening = child["openingElement"] as Record<string, unknown> | undefined;
      const innerTag = opening ? getJsxElementTagName(opening) : undefined;
      if (innerTag === "span" || innerTag === "strong" || innerTag === "div") {
        const innerClasses: string[] = [];
        const innerMap = opening ? getJsxAttributeMap(opening).attrs : undefined;
        const innerCls = innerMap?.get("className") ?? innerMap?.get("class");
        if (innerCls) {
          collectStaticClassStrings(innerCls["value"], innerClasses);
        }
        const innerHasTabular = innerClasses.some((c) => {
          const b = stripVariantPrefixes(c);
          return b === "tabular-nums" || b === "font-mono";
        });
        if (
          !innerHasTabular &&
          Array.isArray(child["children"]) &&
          childrenLookNumericMetric(child["children"] as unknown[], source, 1)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

interface JsxAncestorState {
  tagName: string;
  line: number;
  isAsChild: boolean;
  isTrigger: boolean;
  isForm: boolean;
  isFloatingOverlay: boolean;
  isResponsiveHidden: boolean;
  hasTabularNums: boolean;
  isBorderedBox: boolean;
  paddingPx: number;
  radiusPx: number | undefined;
  isPill: boolean;
}

interface ComponentScopeState {
  name: string;
  startOffset: number;
  endOffset: number;
  distinctSizes: Set<string>;
}

/**
 * Single-pass recursive AST analyzer for all Kanon 2.0 Surface Topology & Anti-Slop rules.
 */
export function analyzeV2FileAst(options: V2AstAnalysisOptions): V2AstAnalysisResult {
  const {
    relPath,
    source,
    program,
    lineStarts,
    ignores,
    isRouteFile,
    hasShellImport,
    importedUiSymbols,
    maxNestedCardDepth,
    maxSizesPerComponent = 4,
  } = options;

  const exemptShadowTagSpans = new Set<string>();
  const rawOverlayLocations: SourceLocation[] = [];
  const topologyFindings: TopologyFindingRecord[] = [];
  const nestedCardFindings: NestedCardFindingRecord[] = [];
  const slopClicheFindings: SlopClicheFindingRecord[] = [];
  const typographicEntropyFindings: TypographicEntropyFindingRecord[] = [];
  const missingTabularNumsLocations: SourceLocation[] = [];
  const opticalRadiusFindings: OpticalRadiusFindingRecord[] = [];
  const darkShadowLocations: SourceLocation[] = [];
  const facadeControlFindings: FacadeControlFindingRecord[] = [];
  const primitiveMismatchFindings: PrimitiveMismatchFindingRecord[] = [];

  const jsxStack: JsxAncestorState[] = [];
  const componentStack: ComponentScopeState[] = [];
  let recordedMissingShellOnRoute = false;

  const markExemptRenderElement = (attr: Record<string, unknown> | undefined): void => {
    if (!attr) {
      return;
    }
    const val = attr["value"] as Record<string, unknown> | null | undefined;
    if (val?.["type"] !== "JSXExpressionContainer") {
      return;
    }
    const expr = unwrapExpr(val["expression"]);
    if (expr?.["type"] === "JSXElement") {
      const innerOpening = expr["openingElement"] as Record<string, unknown> | undefined;
      if (
        innerOpening &&
        typeof innerOpening["start"] === "number" &&
        typeof innerOpening["end"] === "number"
      ) {
        exemptShadowTagSpans.add(`${innerOpening["start"]}:${innerOpening["end"]}`);
      }
    }
  };

  const walkNode = (node: unknown, currentComponentName?: string): void => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walkNode(item);
      }
      return;
    }

    const ast = node as Record<string, unknown>;
    const type = ast["type"];

    // Track named PascalCase React component scopes for per-component typographic entropy
    if (type === "FunctionDeclaration") {
      const idName = (ast["id"] as { name?: string } | null | undefined)?.name;
      if (idName && /^[A-Z]/.test(idName)) {
        const start = typeof ast["start"] === "number" ? ast["start"] : 0;
        const end = typeof ast["end"] === "number" ? ast["end"] : start + 1;
        const scope: ComponentScopeState = {
          name: idName,
          startOffset: start,
          endOffset: end,
          distinctSizes: new Set(),
        };
        componentStack.push(scope);
        walkNode(ast["body"]);
        componentStack.pop();
        if (scope.distinctSizes.size > maxSizesPerComponent) {
          const loc = spanToLocation(relPath, lineStarts, scope.startOffset, scope.endOffset);
          if (!isRuleIgnoredAtLine(ignores, loc.line, "kanon/typographic-entropy")) {
            typographicEntropyFindings.push({
              ...loc,
              endLine: loc.line,
              componentName: scope.name,
              distinctSizes: [...scope.distinctSizes].toSorted(),
            });
          }
        }
        return;
      }
    }

    if (type === "VariableDeclarator") {
      const id = ast["id"] as { type?: string; name?: string } | undefined;
      if (id?.type === "Identifier" && id.name && /^[A-Z]/.test(id.name) && ast["init"]) {
        walkNode(ast["init"], id.name);
        return;
      }
    }

    if (
      (type === "ArrowFunctionExpression" || type === "FunctionExpression") &&
      currentComponentName
    ) {
      const start = typeof ast["start"] === "number" ? ast["start"] : 0;
      const end = typeof ast["end"] === "number" ? ast["end"] : start + 1;
      const scope: ComponentScopeState = {
        name: currentComponentName,
        startOffset: start,
        endOffset: end,
        distinctSizes: new Set(),
      };
      componentStack.push(scope);
      walkNode(ast["body"]);
      componentStack.pop();
      if (scope.distinctSizes.size > maxSizesPerComponent) {
        const loc = spanToLocation(relPath, lineStarts, scope.startOffset, scope.endOffset);
        if (!isRuleIgnoredAtLine(ignores, loc.line, "kanon/typographic-entropy")) {
          typographicEntropyFindings.push({
            ...loc,
            endLine: loc.line,
            componentName: scope.name,
            distinctSizes: [...scope.distinctSizes].toSorted(),
          });
        }
      }
      return;
    }

    if (type === "JSXElement") {
      const opening = ast["openingElement"] as Record<string, unknown> | undefined;
      if (!opening) {
        return;
      }
      const tagName = getJsxElementTagName(opening) ?? "";
      const openStart = typeof opening["start"] === "number" ? opening["start"] : 0;
      const openEnd = typeof opening["end"] === "number" ? opening["end"] : openStart + 1;
      const openLoc = spanToLocation(relPath, lineStarts, openStart, openEnd);
      const openLine = offsetToLine(lineStarts, openStart);
      const { attrs, spreads, hasSpread } = getJsxAttributeMap(opening);
      const children = Array.isArray(ast["children"]) ? (ast["children"] as unknown[]) : [];

      const parent = jsxStack.at(-1);
      if (parent?.isAsChild && /^[a-z]/.test(tagName)) {
        exemptShadowTagSpans.add(`${openStart}:${openEnd}`);
      }
      markExemptRenderElement(attrs.get("render"));

      const classes: string[] = [];
      const classAttr = attrs.get("className") ?? attrs.get("class");
      if (classAttr) {
        collectStaticClassStrings(classAttr["value"], classes);
      }
      const baseClasses = classes.map(stripVariantPrefixes);

      // Record font-size tokens in enclosing React component
      const activeComp = componentStack.at(-1);
      if (activeComp) {
        for (const cls of classes) {
          const sizeTok = extractFontSizeToken(cls);
          if (sizeTok) {
            activeComp.distinctSizes.add(sizeTok);
          }
        }
      }

      // Raw Modal Overlay detection (`kanon/shadow-ui` v2)
      if (
        tagName === "div" &&
        baseClasses.includes("fixed") &&
        baseClasses.includes("inset-0") &&
        baseClasses.some((c) => c === "z-50" || c === "z-40" || c.startsWith("z-[")) &&
        baseClasses.some(
          (c) =>
            c.startsWith("bg-black") || c.startsWith("backdrop-blur") || c.includes("bg-zinc-950/"),
        ) &&
        !isRuleIgnoredAtLine(ignores, openLine, "kanon/shadow-ui")
      ) {
        rawOverlayLocations.push(openLoc);
      }

      // Rule 13: Surface Topology Mismatch
      if (!isRuleIgnoredAtLine(ignores, openLine, "kanon/surface-topology-mismatch")) {
        if (
          (tagName === "section" || tagName === "div" || tagName === "header") &&
          baseClasses.some((c) => HERO_VERTICAL_PADDING.has(c))
        ) {
          const heroCheck = subtreeContainsHeroDisplayAndCenter(ast, classes);
          if (heroCheck.hasCentered && heroCheck.displayToken) {
            topologyFindings.push({
              ...openLoc,
              kind: "hero-leak",
              detail: `<${tagName}> combines marketing hero spacing with centered ${heroCheck.displayToken} display typography`,
            });
          }
        }

        if (tagName === "footer") {
          const footerStats = countFooterColumnsAndLinks(ast, classes);
          if (
            (footerStats.hasMultiColGrid && footerStats.linkCount >= 4) ||
            (footerStats.navGroupCount >= 3 && footerStats.linkCount >= 6)
          ) {
            topologyFindings.push({
              ...openLoc,
              kind: "marketing-footer-leak",
              detail: `Multi-column marketing <footer> (${footerStats.linkCount} links) rendered inside application surface`,
            });
          }
        }

        const isSelfResponsiveHidden =
          classes.includes("hidden") &&
          classes.some((c) => /^(?:sm|md|lg|xl):(?:table|block|flex)$/.test(c));
        const hasResponsiveHiddenAncestor = jsxStack.some((a) => a.isResponsiveHidden);
        if (
          (tagName === "table" || tagName === "Table") &&
          !isSelfResponsiveHidden &&
          !hasResponsiveHiddenAncestor
        ) {
          const cols = countTableHeadColumns(ast);
          if (cols >= 5) {
            topologyFindings.push({
              ...openLoc,
              kind: "mobile-wide-table",
              detail: `<${tagName}> renders ${cols} static columns without a responsive mobile list/card counterpart`,
            });
          }
        }

        if (
          isRouteFile &&
          !hasShellImport &&
          !recordedMissingShellOnRoute &&
          jsxStack.length === 0 &&
          baseClasses.includes("min-h-screen")
        ) {
          recordedMissingShellOnRoute = true;
          topologyFindings.push({
            ...openLoc,
            kind: "missing-shell-on-route",
            detail: `Route root uses document-scroll "min-h-screen" instead of composing the locked Surface AppShell`,
          });
        }
      }

      // Rule 14: Primitive API Mismatch (Radix vs Base UI dialect + component-bound closed variant check)
      const importedPrim = importedUiSymbols.get(tagName);
      if (importedPrim && !isRuleIgnoredAtLine(ignores, openLine, "kanon/primitive-api-mismatch")) {
        const dialect = importedPrim.record.dialect;
        if (dialect === "base-ui" && isTruthyBooleanJsxAttr(attrs.get("asChild"))) {
          primitiveMismatchFindings.push({
            ...openLoc,
            kind: "as-child-on-base-ui",
            component: tagName,
            prop: "asChild",
          });
        } else if (dialect === "radix" && attrs.has("render")) {
          const renderVal = attrs.get("render")?.["value"] as Record<string, unknown> | undefined;
          const renderExpr =
            renderVal?.["type"] === "JSXExpressionContainer"
              ? unwrapExpr(renderVal["expression"])
              : undefined;
          if (renderExpr?.["type"] === "JSXElement") {
            primitiveMismatchFindings.push({
              ...openLoc,
              kind: "render-on-radix",
              component: tagName,
              prop: "render",
            });
          }
        }

        // Only validate variant literals against the exact component's own resolved closed variant set
        // (never merge sibling components' `cva()` definitions from multi-component files like `sidebar.tsx`).
        const componentVariantsMap = importedPrim.record.componentVariants;
        const resolvedPairs =
          componentVariantsMap !== undefined
            ? (componentVariantsMap[importedPrim.exportedName] ?? [])
            : importedPrim.exportedName.toLowerCase() ===
                importedPrim.primitiveName.replace(/-/g, "").toLowerCase()
              ? importedPrim.record.variants
              : [];

        if (resolvedPairs.length > 0) {
          const allowedByGroup = new Map<string, string[]>();
          for (const pair of resolvedPairs) {
            const sep = pair.indexOf(":");
            if (sep > 0) {
              const g = pair.slice(0, sep);
              const v = pair.slice(sep + 1);
              const arr = allowedByGroup.get(g) ?? [];
              arr.push(v);
              allowedByGroup.set(g, arr);
            }
          }
          for (const [groupName, allowedValues] of allowedByGroup) {
            const propAttr = attrs.get(groupName);
            const passedLiteral = getStaticAttrString(propAttr);
            if (passedLiteral !== undefined && !allowedValues.includes(passedLiteral)) {
              primitiveMismatchFindings.push({
                ...openLoc,
                kind: "unknown-variant-literal",
                component: tagName,
                prop: groupName,
                value: passedLiteral,
                allowedValues,
              });
            }
          }
        }
      }

      // Rule 15: Nested Card Entropy (Box-in-Box)
      const isBox = isBorderedPaddedBox(tagName, classes, attrs);
      if (isBox) {
        const boxAncestors = jsxStack.filter((a) => a.isBorderedBox);
        const depth = boxAncestors.length + 1;
        if (
          depth > maxNestedCardDepth &&
          !isRuleIgnoredAtLine(ignores, openLine, "kanon/nested-card-entropy")
        ) {
          const immediateOuter = boxAncestors.at(-1);
          nestedCardFindings.push({
            ...openLoc,
            outerLine: immediateOuter?.line ?? openLine,
            depth,
          });
        }
      }

      // Rule 16: Slop Cliche (purple-indigo gradients, decorative blur orbs, emoji chrome icons)
      if (!isRuleIgnoredAtLine(ignores, openLine, "kanon/slop-cliche")) {
        const hasGradientDir = baseClasses.some(
          (c) => c.startsWith("bg-gradient-to-") || c.startsWith("bg-linear-to-"),
        );
        const purpleStop = baseClasses.find((c) =>
          /^(?:from|via|to)-(?:purple|violet|indigo|fuchsia)-(?:400|500|600)(?:\/\d+)?$/.test(c),
        );
        if (hasGradientDir && purpleStop) {
          slopClicheFindings.push({
            ...openLoc,
            kind: "purple-indigo-gradient",
            token: purpleStop,
          });
        }

        const blurOrbTok = baseClasses.find(
          (c) => c === "blur-2xl" || c === "blur-3xl" || /^blur-\[\d+/.test(c),
        );
        if (
          (tagName === "div" || tagName === "span") &&
          blurOrbTok &&
          baseClasses.includes("absolute") &&
          baseClasses.includes("rounded-full") &&
          !hasNonEmptyVisibleJsxChildren(children)
        ) {
          slopClicheFindings.push({
            ...openLoc,
            kind: "decorative-blur-orb",
            token: blurOrbTok,
          });
        }

        if (CHROME_EMOJI_CONTAINERS.has(tagName)) {
          const emoji = extractLeadingEmojiPictograph(children);
          if (emoji) {
            slopClicheFindings.push({
              ...openLoc,
              kind: "emoji-chrome-icon",
              token: emoji,
            });
          }
        }
      }

      // Rule 18: Missing Tabular Nums on numeric telemetry / table cells / KPI stats
      const selfHasTabular = baseClasses.some((c) => c === "tabular-nums" || c === "font-mono");
      const ancestorHasTabular = jsxStack.some((a) => a.hasTabularNums);
      if (
        !selfHasTabular &&
        !ancestorHasTabular &&
        !isRuleIgnoredAtLine(ignores, openLine, "kanon/missing-tabular-nums")
      ) {
        const isDataCell = tagName === "td" || tagName === "TableCell";
        const isLargeStat = baseClasses.some(
          (c) => c === "text-2xl" || c === "text-3xl" || c === "text-4xl",
        );
        if ((isDataCell || isLargeStat) && childrenLookNumericMetric(children, source)) {
          missingTabularNumsLocations.push(openLoc);
        }
      }

      // Rule 19: Optical Radius Mismatch (direct parent padded container -> child container with r_inner >= r_outer)
      const padPx = extractStaticPaddingPx(classes);
      const { radiusPx, isPill } = extractStaticRadiusPx(classes);
      if (
        parent &&
        parent.paddingPx > 0 &&
        parent.radiusPx !== undefined &&
        parent.radiusPx > 0 &&
        !parent.isPill &&
        radiusPx !== undefined &&
        radiusPx > 0 &&
        !isPill &&
        !NON_OPTICAL_RADIUS_CHILD_TAGS.has(tagName) &&
        radiusPx >= parent.radiusPx &&
        !isRuleIgnoredAtLine(ignores, openLine, "kanon/optical-radius-mismatch")
      ) {
        opticalRadiusFindings.push({
          ...openLoc,
          outerLine: parent.line,
          outerRadiusPx: parent.radiusPx,
          innerRadiusPx: radiusPx,
          paddingPx: parent.paddingPx,
        });
      }

      // Rule 21: Dark Shadow Elevation (`shadow-lg/xl/2xl` on non-floating panels without `dark:shadow-none`)
      const isFloatingSelf =
        isFloatingOverlayTag(tagName) ||
        baseClasses.includes("fixed") ||
        baseClasses.includes("absolute") ||
        baseClasses.includes("sticky") ||
        baseClasses.includes("z-50") ||
        baseClasses.includes("z-40");
      const hasFloatingAncestor = jsxStack.some((a) => a.isFloatingOverlay);
      if (
        !isFloatingSelf &&
        !hasFloatingAncestor &&
        baseClasses.some((c) => c === "shadow-lg" || c === "shadow-xl" || c === "shadow-2xl") &&
        !classes.some(
          (c) => c === "dark:shadow-none" || c === "dark:shadow-sm" || c === "dark:shadow-xs",
        ) &&
        !isRuleIgnoredAtLine(ignores, openLine, "kanon/dark-shadow-elevation")
      ) {
        darkShadowLocations.push(openLoc);
      }

      // Rule 22: Facade Control (no-op / console-only handlers, href="#", unwired <Button> with visible label)
      if (!isRuleIgnoredAtLine(ignores, openLine, "kanon/facade-control")) {
        for (const handlerProp of ["onClick", "onSubmit", "onChange", "onValueChange"]) {
          const handlerKind = classifyInlineHandler(attrs.get(handlerProp), handlerProp);
          if (handlerKind) {
            facadeControlFindings.push({
              ...openLoc,
              kind: handlerKind,
              tag: tagName,
            });
            break;
          }
        }

        if ((tagName === "a" || tagName === "Link") && !attrs.has("onClick")) {
          const href = getStaticAttrString(attrs.get("href"))?.trim();
          if (
            href === "#" ||
            href === "" ||
            href === "javascript:void(0)" ||
            href === "javascript:void(0);"
          ) {
            facadeControlFindings.push({
              ...openLoc,
              kind: "placeholder-href",
              tag: tagName,
            });
          }
        }

        if (tagName === "Button" && !hasSpread) {
          const btnType = getStaticAttrString(attrs.get("type"));
          const hasActionProp =
            attrs.has("onClick") ||
            attrs.has("onPress") ||
            attrs.has("onDoubleClick") ||
            attrs.has("onKeyDown") ||
            attrs.has("onPointerDown") ||
            attrs.has("onMouseDown") ||
            attrs.has("to") ||
            attrs.has("href") ||
            isTruthyBooleanJsxAttr(attrs.get("asChild")) ||
            attrs.has("render") ||
            isTruthyBooleanJsxAttr(attrs.get("disabled")) ||
            attrs.has("form") ||
            btnType === "submit" ||
            btnType === "reset";
          const insideTrigger = jsxStack.some((a) => a.isTrigger || a.isAsChild);
          const insideForm = jsxStack.some((a) => a.isForm) && btnType !== "button";
          if (
            !hasActionProp &&
            !insideTrigger &&
            !insideForm &&
            hasNonEmptyVisibleJsxChildren(children)
          ) {
            facadeControlFindings.push({
              ...openLoc,
              kind: "unwired-button",
              tag: tagName,
            });
          }
        }
      }

      const ancestorEntry: JsxAncestorState = {
        tagName,
        line: openLine,
        isAsChild: isTruthyBooleanJsxAttr(attrs.get("asChild")),
        isTrigger: isTriggerOrNavWrapperTag(tagName),
        isForm: tagName === "form" || tagName === "Form",
        isFloatingOverlay: isFloatingSelf || hasFloatingAncestor,
        isResponsiveHidden:
          (classes.includes("hidden") &&
            classes.some((c) => /^(?:sm|md|lg|xl):(?:table|block|flex)$/.test(c))) ||
          classes.some((c) => /^max-(?:sm|md|lg):hidden$/.test(c)) ||
          jsxStack.some((a) => a.isResponsiveHidden),
        hasTabularNums: selfHasTabular || ancestorHasTabular,
        isBorderedBox: isBox,
        paddingPx: padPx,
        radiusPx,
        isPill,
      };

      // Walk prop attribute expressions and spread attributes BEFORE pushing `ancestorEntry` onto
      // `jsxStack` so JSX passed into props (`<Card header={<Card />} />`) is never treated as a DOM child.
      for (const attr of attrs.values()) {
        if (attr["value"]) {
          walkNode(attr["value"]);
        }
      }
      for (const spread of spreads) {
        if (spread["argument"]) {
          walkNode(spread["argument"]);
        }
      }

      jsxStack.push(ancestorEntry);
      for (const child of children) {
        walkNode(child);
      }
      jsxStack.pop();
      return;
    }

    for (const [key, val] of Object.entries(ast)) {
      if (key === "type" || key === "start" || key === "end" || key === "loc") {
        continue;
      }
      if (val && typeof val === "object") {
        walkNode(val);
      }
    }
  };

  walkNode(program);

  return {
    exemptShadowTagSpans,
    rawOverlayLocations,
    topologyFindings,
    nestedCardFindings,
    slopClicheFindings,
    typographicEntropyFindings,
    missingTabularNumsLocations,
    opticalRadiusFindings,
    darkShadowLocations,
    facadeControlFindings,
    primitiveMismatchFindings,
  };
}
