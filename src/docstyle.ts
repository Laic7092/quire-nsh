// Full computed styles for a chapter's parsed DOM: the CSS subset an EPUB
// actually uses (box model, fonts, colours, lists, tables, breaks, selectors,
// @font-face aliases, variables and simple calc()), keeping layout
// properties as numbers for our own box/flow layout engine.

import {
  matchSelector,
  nodeClassList,
  parseDeclarations,
  parseSelectorList,
  parseStyleSheet,
  type CssDeclaration,
  type CssRule,
  type MediaEnv,
  type ParsedSelector,
  type StyleNode,
} from "./css";
import { resolveFontList } from "./fonts";
import type { Palette } from "./theme";
import type { ReaderSettings } from "./types";

/** A resolved length: points plus a fraction (0..1) of the containing width. */
export interface Length {
  px: number;
  pct: number;
}

export type LengthOrAuto = Length | "auto";

export interface ComputedStyle {
  display:
    | "block"
    | "inline"
    | "inline-block"
    | "list-item"
    | "table"
    | "table-row-group"
    | "table-header-group"
    | "table-footer-group"
    | "table-row"
    | "table-cell"
    | "table-caption"
    | "none";
  visibility: "visible" | "hidden";
  position: "static" | "relative" | "absolute" | "fixed";
  float: "none" | "left" | "right";
  clear: "none" | "left" | "right" | "both";
  color: string;
  backgroundColor: string | null;
  /** Effective background behind this element, for colour contrast checks. */
  backdrop: string;
  backgroundImage: string | null;
  opacity: number;
  fontSize: number;
  lineHeight: number;
  /** Unitless CSS line-height inherited as a ratio; undefined for px lengths. */
  lineHeightRatio?: number;
  fontWeight: number;
  fontStyle: "normal" | "italic";
  fontFamily: string;
  fontVariant: string;
  fontFeatureSettings: string;
  letterSpacing: number;
  wordSpacing: number;
  textAlign: "left" | "center" | "right" | "justify" | "start" | "end";
  textIndent: Length;
  textTransform: "none" | "uppercase" | "lowercase" | "capitalize";
  whiteSpace: "normal" | "pre" | "pre-wrap" | "pre-line" | "nowrap";
  textDecorationLine: string;
  textDecorationColor: string | null;
  textDecorationStyle: "solid" | "double" | "dotted" | "dashed" | "wavy";
  textDecorationThickness: number | "auto" | "from-font";
  textUnderlineOffset: number | "auto";
  textShadow: string | null;
  verticalAlign: "baseline" | "super" | "sub" | "text-top" | "text-bottom" | "middle" | number;
  marginTop: Length;
  marginRight: Length;
  marginBottom: Length;
  marginLeft: Length;
  marginTopAuto: boolean;
  marginRightAuto: boolean;
  marginBottomAuto: boolean;
  marginLeftAuto: boolean;
  paddingTop: Length;
  paddingRight: Length;
  paddingBottom: Length;
  paddingLeft: Length;
  borderTopWidth: number;
  borderRightWidth: number;
  borderBottomWidth: number;
  borderLeftWidth: number;
  borderTopStyle: string;
  borderRightStyle: string;
  borderBottomStyle: string;
  borderLeftStyle: string;
  borderTopColor: string | null;
  borderRightColor: string | null;
  borderBottomColor: string | null;
  borderLeftColor: string | null;
  borderRadius: number;
  width: Length | undefined;
  height: Length | undefined;
  minWidth: Length | undefined;
  maxWidth: Length | undefined;
  minHeight: Length | undefined;
  maxHeight: Length | undefined;
  boxSizing: "content-box" | "border-box";
  listStyleType: string;
  listStylePosition: "outside" | "inside";
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  orphans: number;
  widows: number;
  overflow: "visible" | "hidden";
  /** Text of a generated ::before / ::after box. */
  content?: string;
  direction: "ltr" | "rtl";
  quotes: string;
  hyphens: string;
}

export interface StyledText {
  type: "text";
  text: string;
  style: ComputedStyle;
}

export interface StyledElement {
  type: "element";
  tag: string;
  attrs: Record<string, string>;
  style: ComputedStyle;
  children: StyledNode[];
  pseudoBefore?: StyledText;
  pseudoAfter?: StyledText;
}

export type StyledNode = StyledElement | StyledText;

export interface StyleEnv {
  width: number;
  height: number;
  colorScheme: "light" | "dark";
}

export interface StyleSettings {
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  fontFamily?: "book" | "serif" | "sans-serif";
}

interface CompiledRule {
  rule: CssRule;
  selectors: ParsedSelector[];
}

interface IndexedRule {
  compiled: CompiledRule;
  selector: ParsedSelector;
}

/** Selector index so styling an element only tests rules that can match it. */
interface RuleIndex {
  ruleCount: number;
  universal: IndexedRule[];
  byTag: Map<string, IndexedRule[]>;
  byClass: Map<string, IndexedRule[]>;
  byId: Map<string, IndexedRule[]>;
  pseudoRules: { before: number; after: number };
}

const EMPTY_VARS = new Map<string, string>();

const ZERO: Length = { px: 0, pct: 0 };
const INHERITED_COLOR = "currentcolor";

function len(px = 0, pct = 0): Length {
  return { px, pct };
}

export function resolveLength(value: Length | undefined, base: number): number {
  if (!value) return 0;
  return value.px + value.pct * base;
}

/** Parses a CSS length, including em/rem/%/pt and simple calc(). */
export function parseLength(
  raw: string,
  ctx: { fontSize: number; rootFontSize: number; pxScale?: number; fontRelative?: boolean },
): Length | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (text === "0") return len(0);
  if (text.startsWith("calc(") && text.endsWith(")")) {
    return parseCalc(text.slice(5, -1), ctx);
  }
  const match = text.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|pt|pc|in|cm|mm|em|rem|ex|ch|%|vw|vh|vmin|vmax)?$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  const unit = match[2] ?? "px";
  switch (unit) {
    case "px":
      return len(n * (ctx.pxScale ?? 1));
    case "pt":
      return len(n * (4 / 3) * (ctx.pxScale ?? 1));
    case "pc":
      return len(n * 16 * (ctx.pxScale ?? 1));
    case "in":
      return len(n * 96 * (ctx.pxScale ?? 1));
    case "cm":
      return len(n * 37.795_275_6 * (ctx.pxScale ?? 1));
    case "mm":
      return len(n * 3.779_527_56 * (ctx.pxScale ?? 1));
    case "em":
      return len(n * ctx.fontSize);
    case "rem":
      return len(n * ctx.rootFontSize);
    case "ex":
      return len(n * ctx.fontSize * 0.5);
    case "ch":
      return len(n * ctx.fontSize * 0.6);
    case "%":
      return len(0, n / 100);
    default:
      return null;
  }
}

function parseCalc(
  expr: string,
  ctx: { fontSize: number; rootFontSize: number; pxScale?: number },
): Length | null {
  // Sum/subtract top-level terms; multiplication/division by a plain number.
  const tokens: { sign: 1 | -1; text: string }[] = [];
  let depth = 0;
  let start = 0;
  let sign: 1 | -1 = 1;
  for (let i = 0; i <= expr.length; i += 1) {
    const ch = expr[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if ((i === expr.length || (ch === "+" || ch === "-") && depth === 0) && i > start) {
      tokens.push({ sign, text: expr.slice(start, i).trim() });
      if (i < expr.length) {
        sign = ch === "-" ? -1 : 1;
        start = i + 1;
      }
    } else if (i === start && (ch === "-" || ch === "+") && depth === 0) {
      // Unary sign at the start of a term.
      if (i > 0 && sign !== 1) {
        // handled by previous separator
      }
      if (i === 0 && ch === "-") sign = -1;
      start = i + 1;
    }
  }
  if (tokens.length === 0) return parseLength(expr, ctx);
  let total: Length | null = null;
  for (const token of tokens) {
    let value: Length | null;
    const mul = token.text.match(/^(.+?)\s*\*\s*([+-]?\d*\.?\d+)$/);
    const div = token.text.match(/^(.+?)\s*\/\s*([+-]?\d*\.?\d+)$/);
    if (mul) {
      const inner = parseLength(mul[1], ctx);
      value = inner ? len(inner.px * Number(mul[2]), inner.pct * Number(mul[2])) : null;
    } else if (div) {
      const inner = parseLength(div[1], ctx);
      value = inner && Number(div[2]) !== 0
        ? len(inner.px / Number(div[2]), inner.pct / Number(div[2]))
        : null;
    } else {
      value = parseLength(token.text, ctx);
    }
    if (!value) return null;
    value = { px: value.px * token.sign, pct: value.pct * token.sign };
    total = total ? len(total.px + value.px, total.pct + value.pct) : value;
  }
  return total;
}

export function parseLengthOrAuto(
  raw: string,
  ctx: { fontSize: number; rootFontSize: number; pxScale?: number },
): LengthOrAuto | null {
  const text = raw.trim().toLowerCase();
  if (text === "auto") return "auto";
  if (text === "none") return "auto";
  const value = parseLength(raw, ctx);
  return value;
}

// ---------------------------------------------------------------------------
// Colours

const NAMED_COLORS: Record<string, [number, number, number, number?]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  cyan: [0, 255, 255],
  aqua: [0, 255, 255],
  magenta: [255, 0, 255],
  fuchsia: [255, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  maroon: [128, 0, 0],
  olive: [128, 128, 0],
  lime: [0, 255, 0],
  teal: [0, 128, 128],
  navy: [0, 0, 128],
  purple: [128, 0, 128],
  orange: [255, 165, 0],
  brown: [165, 42, 42],
  pink: [255, 192, 203],
  gold: [255, 215, 0],
  ivory: [255, 255, 240],
  beige: [245, 245, 220],
  tan: [210, 180, 140],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  gainsboro: [220, 220, 220],
  whitesmoke: [245, 245, 245],
  snow: [255, 250, 250],
  linen: [250, 240, 230],
  wheat: [245, 222, 179],
  chocolate: [210, 105, 30],
  crimson: [220, 20, 60],
  darkred: [139, 0, 0],
  darkgreen: [0, 100, 0],
  darkblue: [0, 0, 139],
  darkorange: [255, 140, 0],
  coral: [255, 127, 80],
  salmon: [250, 128, 114],
  tomato: [255, 99, 71],
  skyblue: [135, 206, 235],
  steelblue: [70, 130, 180],
  royalblue: [65, 105, 225],
  midnightblue: [25, 25, 112],
  indigo: [75, 0, 130],
  violet: [238, 130, 238],
  plum: [221, 160, 221],
  orchid: [218, 112, 214],
  lavender: [230, 230, 250],
  khaki: [240, 230, 140],
  peru: [205, 133, 63],
  sienna: [160, 82, 45],
  saddlebrown: [139, 69, 19],
};

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(raw: string): Rgba | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (text in NAMED_COLORS) {
    const [r, g, b, a] = NAMED_COLORS[text];
    return { r, g, b, a: a ?? 1 };
  }
  const hex = text.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const rawHex = hex[1];
    if (rawHex.length === 3 || rawHex.length === 4) {
      const r = parseInt(rawHex[0] + rawHex[0], 16);
      const g = parseInt(rawHex[1] + rawHex[1], 16);
      const b = parseInt(rawHex[2] + rawHex[2], 16);
      const a = rawHex.length === 4 ? parseInt(rawHex[3] + rawHex[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    if (rawHex.length === 6 || rawHex.length === 8) {
      const r = parseInt(rawHex.slice(0, 2), 16);
      const g = parseInt(rawHex.slice(2, 4), 16);
      const b = parseInt(rawHex.slice(4, 6), 16);
      const a = rawHex.length === 8 ? parseInt(rawHex.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
    return null;
  }
  const fn = text.match(/^(rgba?|hsla?)\(([^)]+)\)$/);
  if (fn) {
    const parts = fn[2].split(/[,\s/]+/).filter(Boolean);
    if (parts.length >= 3) {
      const num = (part: string) => {
        const value = part.endsWith("%") ? Number(part.slice(0, -1)) * 2.55 : Number(part);
        return Number.isFinite(value) ? value : 0;
      };
      if (fn[1].startsWith("rgb")) {
        const a = parts[3] !== undefined
          ? (parts[3].endsWith("%") ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]))
          : 1;
        return { r: num(parts[0]), g: num(parts[1]), b: num(parts[2]), a: Number.isFinite(a) ? a : 1 };
      }
      const h = ((Number(parts[0].replace("deg", "")) % 360) + 360) % 360;
      const s = Number(parts[1].replace("%", "")) / 100;
      const l = Number(parts[2].replace("%", "")) / 100;
      const a = parts[3] !== undefined
        ? (parts[3].endsWith("%") ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]))
        : 1;
      if (!Number.isFinite(s) || !Number.isFinite(l)) return null;
      const c = (1 - Math.abs(2 * l - 1)) * s;
      const hp = h / 60;
      const x = c * (1 - Math.abs((hp % 2) - 1));
      let r = 0, g = 0, b = 0;
      if (hp < 1) [r, g, b] = [c, x, 0];
      else if (hp < 2) [r, g, b] = [x, c, 0];
      else if (hp < 3) [r, g, b] = [0, c, x];
      else if (hp < 4) [r, g, b] = [0, x, c];
      else if (hp < 5) [r, g, b] = [x, 0, c];
      else [r, g, b] = [c, 0, x];
      const m = l - c / 2;
      return {
        r: Math.round((r + m) * 255),
        g: Math.round((g + m) * 255),
        b: Math.round((b + m) * 255),
        a: Number.isFinite(a) ? a : 1,
      };
    }
  }
  return null;
}

function luminance(color: Rgba): number {
  const channel = (value: number) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function parseColorValue(raw: string, currentColor: string): { color: string | null; valid: boolean } {
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (!text) return { color: null, valid: false };
  if (lower === "inherit") return { color: currentColor, valid: true };
  if (lower === "currentcolor") return { color: currentColor, valid: true };
  if (lower === "transparent" || lower === "none") return { color: null, valid: true };
  if (!parseColor(text)) return { color: null, valid: false };
  return { color: text, valid: true };
}

// ---------------------------------------------------------------------------
// Style computation

export interface ChapterStyleContext {
  settings: StyleSettings;
  palette: Palette;
  env: StyleEnv;
  sheets: string[];
}

interface RuleSet {
  rules: CompiledRule[];
  fontFaces: ReturnType<typeof parseStyleSheet>["fontFaces"];
  index: RuleIndex;
  /** True when identical empty-attribute siblings under one parent share a style. */
  cacheSiblings: boolean;
}

function pushIndexed(
  map: Map<string, IndexedRule[]>,
  key: string,
  entry: IndexedRule,
): void {
  const list = map.get(key);
  if (list) list.push(entry);
  else map.set(key, [entry]);
}

function indexSelector(
  index: RuleIndex,
  compiled: CompiledRule,
  selector: ParsedSelector,
): void {
  if (selector.pseudoElement === "before") index.pseudoRules.before += 1;
  else if (selector.pseudoElement === "after") index.pseudoRules.after += 1;
  const compound = selector.compounds[selector.compounds.length - 1];
  const entry: IndexedRule = { compiled, selector };
  if (!compound) index.universal.push(entry);
  else if (compound.id !== null) pushIndexed(index.byId, compound.id, entry);
  else if (compound.classes.length > 0) {
    pushIndexed(index.byClass, compound.classes[0], entry);
  } else if (compound.tag) pushIndexed(index.byTag, compound.tag, entry);
  else index.universal.push(entry);
}

interface CompiledSheetCacheEntry {
  key: string;
  sheets: readonly string[];
  ruleSet: RuleSet;
}

/** Reuses parsed rules across a chapter's segments and chapters of the same book. */
const compiledSheetCache: CompiledSheetCacheEntry[] = [];
const COMPILED_SHEET_CACHE_LIMIT = 8;

function textHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

function compileSheets(sheets: readonly string[], env: StyleEnv): RuleSet {
  const key =
    `${env.width ?? ""}|${env.height ?? ""}|${env.colorScheme ?? ""}|` +
    sheets.map(textHash).join(",");
  for (let index = compiledSheetCache.length - 1; index >= 0; index -= 1) {
    const entry = compiledSheetCache[index];
    if (
      entry.key === key &&
      entry.sheets.length === sheets.length &&
      entry.sheets.every((sheet, at) => sheet === sheets[at])
    ) {
      compiledSheetCache.splice(index, 1);
      compiledSheetCache.push(entry);
      return entry.ruleSet;
    }
  }
  const rules: CompiledRule[] = [];
  const fontFaces: RuleSet["fontFaces"] = [];
  const index: RuleIndex = {
    ruleCount: 0,
    universal: [],
    byTag: new Map(),
    byClass: new Map(),
    byId: new Map(),
    pseudoRules: { before: 0, after: 0 },
  };
  let order = 0;
  let cacheSiblings = true;
  for (const css of sheets) {
    const sheet = parseStyleSheet(css, {
      width: env.width,
      height: env.height,
      colorScheme: env.colorScheme,
    });
    fontFaces.push(...sheet.fontFaces);
    for (const rule of sheet.rules) {
      rule.order = order;
      order += 1;
      const selectors = parseSelectorList(rule.selectors);
      if (selectors.length === 0) continue;
      const compiled: CompiledRule = { rule, selectors };
      rules.push(compiled);
      index.ruleCount += 1;
      for (const selector of selectors) {
        indexSelector(index, compiled, selector);
        if (
          cacheSiblings &&
          (selector.combinators.some((item) => item === "+" || item === "~") ||
            selector.compounds.some((compound) => compound.pseudos.length > 0))
        ) {
          cacheSiblings = false;
        }
      }
    }
  }
  const ruleSet: RuleSet = { rules, fontFaces, index, cacheSiblings };
  compiledSheetCache.push({ key, sheets: sheets.slice(), ruleSet });
  while (compiledSheetCache.length > COMPILED_SHEET_CACHE_LIMIT) {
    compiledSheetCache.shift();
  }
  return ruleSet;
}

interface Ctx {
  rootFontSize: number;
  pxScale: number;
  rootLineHeight: number;
  defaultColor: string;
  settings: StyleSettings;
  palette: Palette;
  themeDark: boolean;
}

function baseStyle(ctx: Ctx): ComputedStyle {
  return {
    display: "block",
    visibility: "visible",
    position: "static",
    float: "none",
    clear: "none",
    color: ctx.defaultColor,
    backgroundColor: null,
    backdrop: ctx.palette.background,
    backgroundImage: null,
    opacity: 1,
    fontSize: ctx.rootFontSize,
    lineHeight: ctx.rootLineHeight,
    lineHeightRatio: ctx.settings.lineHeight,
    fontWeight: 400,
    fontStyle: "normal",
    fontFamily: "",
    fontVariant: "",
    fontFeatureSettings: "",
    letterSpacing: 0,
    wordSpacing: 0,
    textAlign: "start",
    textIndent: ZERO,
    textTransform: "none",
    whiteSpace: "normal",
    textDecorationLine: "none",
    textDecorationColor: null,
    textDecorationStyle: "solid",
    textDecorationThickness: "auto",
    textUnderlineOffset: "auto",
    textShadow: null,
    verticalAlign: "baseline",
    marginTop: ZERO,
    marginRight: ZERO,
    marginBottom: ZERO,
    marginLeft: ZERO,
    marginTopAuto: false,
    marginRightAuto: false,
    marginBottomAuto: false,
    marginLeftAuto: false,
    paddingTop: ZERO,
    paddingRight: ZERO,
    paddingBottom: ZERO,
    paddingLeft: ZERO,
    borderTopWidth: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    borderTopStyle: "none",
    borderRightStyle: "none",
    borderBottomStyle: "none",
    borderLeftStyle: "none",
    borderTopColor: null,
    borderRightColor: null,
    borderBottomColor: null,
    borderLeftColor: null,
    borderRadius: 0,
    width: undefined,
    height: undefined,
    minWidth: undefined,
    maxWidth: undefined,
    minHeight: undefined,
    maxHeight: undefined,
    boxSizing: "content-box",
    listStyleType: "disc",
    listStylePosition: "outside",
    breakBefore: "auto",
    breakAfter: "auto",
    breakInside: "auto",
    orphans: 2,
    widows: 2,
    overflow: "visible",
    direction: "ltr",
    quotes: "“”‘’",
    hyphens: "manual",
  };
}

function inheritStyle(parent: ComputedStyle, ctx: Ctx): ComputedStyle {
  const style = baseStyle(ctx);
  style.display = "inline";
  style.visibility = parent.visibility;
  style.color = parent.color;
  style.backdrop = parent.backdrop;
  style.fontSize = parent.fontSize;
  style.lineHeight = parent.lineHeight;
  style.lineHeightRatio = parent.lineHeightRatio;
  style.fontWeight = parent.fontWeight;
  style.fontStyle = parent.fontStyle;
  style.fontFamily = parent.fontFamily;
  style.fontVariant = parent.fontVariant;
  style.fontFeatureSettings = parent.fontFeatureSettings;
  style.letterSpacing = parent.letterSpacing;
  style.wordSpacing = parent.wordSpacing;
  style.textAlign = parent.textAlign;
  style.textIndent = parent.textIndent;
  style.textTransform = parent.textTransform;
  style.whiteSpace = parent.whiteSpace;
  style.textDecorationLine = parent.textDecorationLine;
  style.textDecorationColor = parent.textDecorationColor;
  style.textDecorationStyle = parent.textDecorationStyle;
  style.textDecorationThickness = parent.textDecorationThickness;
  style.textUnderlineOffset = parent.textUnderlineOffset;
  style.textShadow = parent.textShadow;
  style.listStyleType = parent.listStyleType;
  style.listStylePosition = parent.listStylePosition;
  style.orphans = parent.orphans;
  style.widows = parent.widows;
  style.direction = parent.direction;
  style.quotes = parent.quotes;
  style.hyphens = parent.hyphens;
  return style;
}

const BLOCK_TAGS = new Set([
  "html", "body", "div", "p", "h1", "h2", "h3", "h4", "h5", "h6",
  "blockquote", "pre", "ul", "ol", "li", "dl", "dt", "dd", "figure",
  "figcaption", "section", "article", "aside", "header", "footer", "main",
  "nav", "address", "fieldset", "form", "hr", "table", "thead", "tbody",
  "tfoot", "tr", "td", "th", "caption", "details", "summary", "center",
]);

function uaStyle(node: StyleNode, parent: ComputedStyle, ctx: Ctx): ComputedStyle {
  const style = inheritStyle(parent, ctx);
  const tag = node.tag;
  const block = BLOCK_TAGS.has(tag);
  style.display = tag === "li" ? "list-item" : block ? "block" : "inline";
  if (tag === "table") style.display = "table";
  else if (tag === "thead") style.display = "table-header-group";
  else if (tag === "tbody") style.display = "table-row-group";
  else if (tag === "tfoot") style.display = "table-footer-group";
  else if (tag === "tr") style.display = "table-row";
  else if (tag === "td" || tag === "th") style.display = "table-cell";
  else if (tag === "caption") style.display = "table-caption";
  else if (tag === "img" || tag === "svg" || tag === "input") style.display = "inline-block";

  const em = (n: number) => len(style.fontSize * n);
  switch (tag) {
    case "strong":
    case "b":
      if (style.fontWeight < 600) style.fontWeight = 700;
      break;
    case "em":
    case "i":
    case "cite":
    case "var":
    case "dfn":
      style.fontStyle = "italic";
      break;
    case "u":
    case "ins":
      style.textDecorationLine = "underline";
      break;
    case "s":
    case "strike":
    case "del":
      style.textDecorationLine = "line-through";
      break;
    case "sup":
      style.verticalAlign = "super";
      style.fontSize = Math.max(1, style.fontSize * 0.75);
      break;
    case "sub":
      style.verticalAlign = "sub";
      style.fontSize = Math.max(1, style.fontSize * 0.75);
      break;
    case "small":
      style.fontSize = Math.max(1, style.fontSize * 0.85);
      break;
    case "big":
      style.fontSize *= 1.15;
      break;
    case "mark":
      style.backgroundColor = "#fde68a";
      style.color = "#111111";
      break;
    case "a":
      if (node.attrs.href) {
        style.color = ctx.palette.accent;
        style.textDecorationLine = "underline";
      }
      break;
    case "code":
    case "kbd":
    case "samp":
    case "tt":
    case "pre":
      style.fontFamily = "monospace";
      break;
    case "pre":
      style.whiteSpace = "pre-wrap";
      style.marginTop = em(1);
      style.marginBottom = em(1);
      break;
    case "center":
      style.textAlign = "center";
      break;
    case "h1":
      style.fontWeight = 700;
      style.fontSize *= 2;
      style.marginTop = em(0.67);
      style.marginBottom = em(0.67);
      break;
    case "h2":
      style.fontWeight = 700;
      style.fontSize *= 1.5;
      style.marginTop = em(0.83);
      style.marginBottom = em(0.83);
      break;
    case "h3":
      style.fontWeight = 700;
      style.fontSize *= 1.17;
      style.marginTop = em(1);
      style.marginBottom = em(1);
      break;
    case "h4":
      style.fontWeight = 700;
      style.marginTop = em(1.33);
      style.marginBottom = em(1.33);
      break;
    case "h5":
      style.fontWeight = 700;
      style.fontSize *= 0.83;
      style.marginTop = em(1.67);
      style.marginBottom = em(1.67);
      break;
    case "h6":
      style.fontWeight = 700;
      style.fontSize *= 0.67;
      style.marginTop = em(2.33);
      style.marginBottom = em(2.33);
      break;
    case "p":
      style.marginTop = em(1);
      style.marginBottom = em(1);
      break;
    case "blockquote":
      style.marginTop = em(1);
      style.marginBottom = em(1);
      style.marginLeft = em(2.5);
      style.marginRight = em(2.5);
      break;
    case "ul":
    case "ol":
      style.marginTop = em(1);
      style.marginBottom = em(1);
      style.paddingLeft = em(2.5);
      style.listStyleType = tag === "ol" ? "decimal" : "disc";
      break;
    case "menu":
      style.listStyleType = "disc";
      break;
    case "dl":
      style.marginTop = em(1);
      style.marginBottom = em(1);
      break;
    case "dd":
      style.marginLeft = em(2.5);
      break;
    case "hr":
      style.marginTop = em(0.5);
      style.marginBottom = em(0.5);
      style.borderTopWidth = 1;
      style.borderTopStyle = "solid";
      style.borderTopColor = INHERITED_COLOR;
      break;
    case "table":
      style.marginTop = em(0.5);
      style.marginBottom = em(0.5);
      break;
    case "caption":
      style.textAlign = "center";
      style.marginBottom = em(0.3);
      break;
    case "td":
    case "th":
      style.paddingTop = len(1);
      style.paddingBottom = len(1);
      style.paddingLeft = len(2);
      style.paddingRight = len(2);
      if (tag === "th") {
        style.fontWeight = 700;
        style.textAlign = "center";
      }
      break;
    case "th":
      break;
    case "details":
    case "summary":
      style.marginTop = em(0.5);
      style.marginBottom = em(0.5);
      break;
    case "title":
    case "head":
    case "style":
    case "script":
    case "meta":
    case "link":
    case "base":
    case "noscript":
    case "template":
      style.display = "none";
      break;
    default:
      break;
  }
  if ("hidden" in node.attrs) style.display = "none";
  if (node.attrs.align) {
    const align = node.attrs.align.trim().toLowerCase();
    if (align === "center" || align === "right" || align === "left" || align === "justify") {
      style.textAlign = align;
    }
  }
  if (node.attrs.bgcolor) {
    const value = parseColorValue(node.attrs.bgcolor, style.color);
    if (value.valid && value.color) style.backgroundColor = value.color;
  }
  if (node.attrs.color) {
    const value = parseColorValue(node.attrs.color, style.color);
    if (value.valid && value.color) style.color = value.color;
  }
  if (tag === "font" && node.attrs.face) {
    style.fontFamily = node.attrs.face;
  }
  if (tag === "table") {
    const border = node.attrs.border ? Number(node.attrs.border) : 0;
    if (Number.isFinite(border) && border > 0) {
      style.borderTopWidth = style.borderRightWidth = style.borderBottomWidth = style.borderLeftWidth = 1;
      for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
        (style as unknown as Record<string, string>)[`border${side}Style`] = "solid";
        (style as unknown as Record<string, string>)[`border${side}Color`] = INHERITED_COLOR;
      }
    }
  }
  if (style.lineHeightRatio !== undefined) {
    style.lineHeight = style.fontSize * style.lineHeightRatio;
  }
  return style;
}

interface DeclEntry {
  decl: CssDeclaration;
  spec: number;
  order: number;
  inline: boolean;
}

function resolveVars(value: string, vars: Map<string, string>, depth = 0): string {
  if (depth > 8 || !value.includes("var(")) return value;
  let out = "";
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at < 0) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, at);
    let j = at + 4;
    let level = 1;
    while (j < value.length && level > 0) {
      if (value[j] === "(") level += 1;
      else if (value[j] === ")") level -= 1;
      j += 1;
    }
    const inner = value.slice(at + 4, j - 1);
    const comma = inner.indexOf(",");
    const name = (comma >= 0 ? inner.slice(0, comma) : inner).trim();
    const fallback = comma >= 0 ? inner.slice(comma + 1).trim() : "";
    const replacement = vars.get(name) ?? fallback;
    out += resolveVars(replacement, vars, depth + 1);
    i = j;
  }
  return resolveVars(out, vars, depth + 1);
}

function hasNodeAttrs(node: StyleNode): boolean {
  const attrs = node.attrs;
  if (!attrs) return false;
  for (const key in attrs) {
    if (Object.prototype.hasOwnProperty.call(attrs, key)) return true;
  }
  return false;
}

function collectEntries(
  node: StyleNode,
  rules: RuleIndex,
  pseudo: "before" | "after" | null,
): DeclEntry[] {
  const entries: DeclEntry[] = [];
  if (rules.ruleCount > 0) {
    const bestSpecs = new Map<CompiledRule, number>();
    const consider = (list: readonly IndexedRule[] | undefined): void => {
      if (!list) return;
      for (const entry of list) {
        const selector = entry.selector;
        if ((selector.pseudoElement ?? null) !== pseudo) continue;
        const spec = matchSelector(node, selector, true);
        if (spec === null) continue;
        const previous = bestSpecs.get(entry.compiled);
        if (previous === undefined || spec > previous) {
          bestSpecs.set(entry.compiled, spec);
        }
      }
    };
    consider(rules.universal);
    consider(rules.byTag.get(node.tag));
    if (node.attrs.id) consider(rules.byId.get(node.attrs.id));
    for (const name of nodeClassList(node)) consider(rules.byClass.get(name));
    for (const [compiled, spec] of bestSpecs) {
      compiled.rule.declarations.forEach((decl, index) => {
        entries.push({
          decl,
          spec,
          order: compiled.rule.order * 8192 + index,
          inline: false,
        });
      });
    }
  }
  if (!pseudo && node.attrs.style) {
    parseDeclarations(node.attrs.style).forEach((decl, index) => {
      entries.push({ decl, spec: 100_000, order: 2_000_000_000 + index, inline: true });
    });
  }
  if (
    !pseudo &&
    (node.attrs.width ||
      node.attrs.height ||
      "nowrap" in node.attrs ||
      node.attrs.valign)
  ) {
    const attrDecls: [string, string | undefined][] = [];
    if (node.attrs.width) attrDecls.push(["width", node.attrs.width]);
    if (node.attrs.height) attrDecls.push(["height", node.attrs.height]);
    if ("nowrap" in node.attrs) attrDecls.push(["white-space", "nowrap"]);
    if (node.attrs.valign) attrDecls.push(["vertical-align", node.attrs.valign]);
    let index = 1;
    for (const [name, raw] of attrDecls) {
      if (!raw) continue;
      let value = raw.trim();
      if (/^[+-]?\d+(\.\d+)?$/.test(value)) value = `${value}px`;
      entries.push({
        decl: { name, value, important: false },
        spec: 0,
        order: -1_000_000 + index,
        inline: false,
      });
      index += 1;
    }
  }
  if (entries.length > 1) {
    entries.sort((a, b) => {
      const ai = a.decl.important ? 1 : 0;
      const bi = b.decl.important ? 1 : 0;
      if (ai !== bi) return ai - bi;
      // Author important beats inline normal; inline important still wins via order/spec.
      if (a.spec !== b.spec) return a.spec - b.spec;
      return a.order - b.order;
    });
  }
  return entries;
}

function computeElementStyle(
  node: StyleNode,
  parentStyle: ComputedStyle,
  rules: RuleIndex,
  ctx: Ctx,
  pseudo: "before" | "after" | null = null,
  parentVars?: Map<string, string>,
  varsOut?: { value: Map<string, string> },
): ComputedStyle {
  const style = pseudo ? inheritStyle(parentStyle, ctx) : uaStyle(node, parentStyle, ctx);
  if (pseudo) style.display = "inline";
  const entries = collectEntries(node, rules, pseudo);
  let vars = parentVars ?? EMPTY_VARS;
  let ownsVars = false;
  for (const entry of entries) {
    if (entry.decl.name.startsWith("--")) {
      if (!ownsVars) {
        vars = new Map(vars);
        ownsVars = true;
      }
      vars.set(entry.decl.name, resolveVars(entry.decl.value.trim(), vars));
    }
  }
  if (varsOut) varsOut.value = vars;
  for (const entry of entries) {
    const name = entry.decl.name;
    if (name.startsWith("--")) continue;
    const raw = resolveVars(entry.decl.value.trim(), vars);
    applyDeclaration(style, name, raw, parentStyle, ctx, vars);
  }
  if (!pseudo) {
    // The reader's line-height and paragraph-spacing controls are reading
    // preferences: they apply over the book's CSS just as a browser reader's
    // typography sliders do.
    style.lineHeightRatio = ctx.settings.lineHeight;
    style.lineHeight = Math.max(1, style.fontSize * ctx.settings.lineHeight);
    if (
      ctx.settings.fontFamily &&
      ctx.settings.fontFamily !== "book" &&
      node.tag !== "code" &&
      node.tag !== "pre" &&
      node.tag !== "kbd" &&
      node.tag !== "samp" &&
      node.tag !== "tt"
    ) {
      style.fontFamily = ctx.settings.fontFamily;
    }
    if (ctx.settings.paragraphSpacing > 0 && node.tag === "p") {
      const extra = Math.max(1, ctx.settings.fontSize * ctx.settings.lineHeight) * ctx.settings.paragraphSpacing;
      style.marginBottom = {
        px: style.marginBottom.px + extra,
        pct: style.marginBottom.pct,
      };
    }
  }
  if (!pseudo) {
    if (
      style.color !== parentStyle.color ||
      style.backgroundColor !== parentStyle.backgroundColor
    ) {
      normalizeThemeColor(style, ctx);
    }
    if (style.backgroundColor) style.backdrop = style.backgroundColor;
  }
  return style;
}

function wordOf(display: string): string {
  return display;
}

function normalizeThemeColor(style: ComputedStyle, ctx: Ctx) {
  const color = style.color;
  const rgba = parseColor(color);
  const effectiveBg = style.backgroundColor ?? style.backdrop;
  const bgRgba = effectiveBg ? parseColor(effectiveBg) : null;
  const bgLum = bgRgba && bgRgba.a > 0.2 ? luminance(bgRgba) : ctx.themeDark ? 0.02 : 0.98;
  if (rgba && rgba.a > 0.05) {
    const lum = luminance(rgba);
    // Keep explicit readable colours; replace black/white defaults that would
    // disappear on the reader's background.
    if (ctx.themeDark) {
      if (lum < 0.18 && bgLum < 0.2) style.color = ctx.palette.foreground;
      else if (lum > 0.75 && bgLum > 0.7) style.color = "#111111";
    } else {
      if (lum > 0.86 && bgLum > 0.7) style.color = ctx.palette.foreground;
      else if (lum < 0.2 && bgLum < 0.2) style.color = "#f5f5f5";
    }
  }
  if (style.backgroundColor && ctx.themeDark) {
    if (bgRgba && bgRgba.a > 0.2) {
      const lum = luminance(bgRgba);
      const spread = Math.max(bgRgba.r, bgRgba.g, bgRgba.b) - Math.min(bgRgba.r, bgRgba.g, bgRgba.b);
      if (lum > 0.72 && spread < 28) {
        style.backgroundColor = ctx.palette.card;
        if (rgba && luminance(rgba) < 0.3) style.color = ctx.palette.foreground;
      }
    }
  }
}

function calcCtx(parentStyle: ComputedStyle, ctx: Ctx, style?: ComputedStyle) {
  return {
    fontSize: parentStyle.fontSize,
    rootFontSize: ctx.rootFontSize,
    pxScale: 1,
  };
}

function applyDeclaration(
  style: ComputedStyle,
  name: string,
  raw: string,
  parent: ComputedStyle,
  ctx: Ctx,
  vars: Map<string, string>,
) {
  const value = raw.trim();
  if (!value) return;
  const lower = value.toLowerCase();
  if (lower === "inherit" || lower === "unset") {
    inheritProperty(style, name, parent, ctx);
    return;
  }
  if (lower === "initial") {
    initialProperty(style, name, ctx);
    return;
  }
  const lctx = calcCtx(parent, ctx, style);
  const length = (text: string) => parseLength(text, {
    fontSize: style.fontSize,
    rootFontSize: ctx.rootFontSize,
    pxScale: 1,
  });
  const parentLength = (text: string) => parseLength(text, {
    fontSize: parent.fontSize,
    rootFontSize: ctx.rootFontSize,
    pxScale: 1,
  });

  switch (name) {
    case "display": {
      const display = parseDisplay(lower);
      if (display) style.display = display;
      return;
    }
    case "visibility": {
      if (lower === "hidden" || lower === "collapse") style.visibility = "hidden";
      else if (lower === "visible") style.visibility = "visible";
      return;
    }
    case "position": {
      if (lower === "static" || lower === "relative" || lower === "absolute" || lower === "fixed") {
        style.position = lower;
      }
      return;
    }
    case "float": {
      if (lower === "left" || lower === "right" || lower === "none") style.float = lower;
      return;
    }
    case "clear": {
      if (lower === "left" || lower === "right" || lower === "both" || lower === "none") style.clear = lower;
      return;
    }
    case "color": {
      const parsed = parseColorValue(value, style.color);
      if (parsed.valid && parsed.color) style.color = parsed.color;
      return;
    }
    case "background-color": {
      const parsed = parseColorValue(value, style.color);
      if (parsed.valid) style.backgroundColor = parsed.color;
      return;
    }
    case "background": {
      const parsed = parseBackgroundShorthand(value, style.color);
      if (parsed !== undefined) style.backgroundColor = parsed;
      return;
    }
    case "background-image": {
      if (lower === "none") style.backgroundImage = null;
      else style.backgroundImage = value;
      return;
    }
    case "opacity": {
      const n = Number(value);
      if (Number.isFinite(n)) style.opacity = Math.max(0, Math.min(1, n));
      return;
    }
    case "font-size": {
      const size = parseFontSize(value, parent.fontSize, ctx);
      if (size !== null) {
        style.fontSize = size;
        if (style.lineHeightRatio !== undefined) {
          style.lineHeight = size * style.lineHeightRatio;
        }
      }
      return;
    }
    case "line-height": {
      if (lower === "normal") {
        style.lineHeightRatio = 1.4;
        style.lineHeight = style.fontSize * 1.4;
      } else {
        const num = Number(value);
        if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(value) && Number.isFinite(num) && num > 0) {
          style.lineHeightRatio = num;
          style.lineHeight = style.fontSize * num;
        } else {
          const parsed = parseLength(value, {
            fontSize: style.fontSize,
            rootFontSize: ctx.rootFontSize,
            pxScale: 1,
          });
          if (parsed) {
            style.lineHeightRatio = undefined;
            style.lineHeight = parsed.pct > 0 ? style.fontSize * parsed.pct : parsed.px;
          }
        }
      }
      if (style.lineHeight < 1) style.lineHeight = style.fontSize;
      return;
    }
    case "font-weight": {
      const weight = parseWeight(lower, parent.fontWeight);
      if (weight !== null) style.fontWeight = weight;
      return;
    }
    case "font-style": {
      if (lower === "italic" || lower.startsWith("oblique")) style.fontStyle = "italic";
      else if (lower === "normal") style.fontStyle = "normal";
      return;
    }
    case "font-family": {
      style.fontFamily = value;
      return;
    }
    case "font": {
      applyFontShorthand(style, value, parent, ctx);
      return;
    }
    case "font-variant": {
      style.fontVariant = value;
      return;
    }
    case "font-feature-settings": {
      style.fontFeatureSettings = value;
      return;
    }
    case "letter-spacing": {
      if (lower === "normal") style.letterSpacing = 0;
      else {
        const parsed = length(value);
        if (parsed) style.letterSpacing = parsed.px + parsed.pct * style.fontSize;
      }
      return;
    }
    case "word-spacing": {
      if (lower === "normal") style.wordSpacing = 0;
      else {
        const parsed = length(value);
        if (parsed) style.wordSpacing = parsed.px + parsed.pct * style.fontSize;
      }
      return;
    }
    case "text-align": {
      if (lower === "center" || lower === "right" || lower === "left" || lower === "justify" || lower === "start" || lower === "end") {
        style.textAlign = lower;
      } else if (lower === "justify-all") {
        style.textAlign = "justify";
      }
      return;
    }
    case "text-indent": {
      const parsed = length(value);
      if (parsed) style.textIndent = parsed;
      return;
    }
    case "text-transform": {
      if (lower === "uppercase" || lower === "lowercase" || lower === "capitalize" || lower === "none") {
        style.textTransform = lower;
      }
      return;
    }
    case "white-space": {
      if (lower === "pre" || lower === "pre-wrap" || lower === "pre-line" || lower === "nowrap" || lower === "normal") {
        style.whiteSpace = lower;
      }
      return;
    }
    case "text-decoration":
    case "text-decoration-line": {
      const parts = lower.split(/\s+/);
      if (parts.includes("none")) {
        style.textDecorationLine = "none";
      } else {
        const lines: string[] = [];
        if (parts.includes("underline")) lines.push("underline");
        if (parts.includes("line-through")) lines.push("line-through");
        if (parts.includes("overline")) lines.push("overline");
        if (lines.length > 0 || name === "text-decoration-line") {
          style.textDecorationLine = lines.length > 0 ? lines.join(" ") : "none";
        }
        for (const part of parts) {
          if (part === "solid" || part === "double" || part === "dotted" || part === "dashed" || part === "wavy") {
            style.textDecorationStyle = part;
          }
        }
        // A colour in the shorthand.
        if (name === "text-decoration") {
          for (const token of splitTokens(value)) {
            const parsed = parseColorValue(token, style.color);
            if (parsed.valid && parsed.color) {
              style.textDecorationColor = parsed.color;
              break;
            }
          }
        }
      }
      return;
    }
    case "text-decoration-color": {
      const parsed = parseColorValue(value, style.color);
      if (parsed.valid) style.textDecorationColor = parsed.color;
      return;
    }
    case "text-decoration-style": {
      if (lower === "solid" || lower === "double" || lower === "dotted" || lower === "dashed" || lower === "wavy") {
        style.textDecorationStyle = lower;
      }
      return;
    }
    case "text-decoration-thickness": {
      if (lower === "auto" || lower === "from-font") style.textDecorationThickness = lower;
      else {
        const parsed = length(value);
        if (parsed) style.textDecorationThickness = parsed.px;
      }
      return;
    }
    case "text-underline-offset": {
      if (lower === "auto") style.textUnderlineOffset = "auto";
      else {
        const parsed = length(value);
        if (parsed) style.textUnderlineOffset = parsed.px;
      }
      return;
    }
    case "text-shadow": {
      style.textShadow = lower === "none" ? null : value;
      return;
    }
    case "vertical-align": {
      if (lower === "baseline" || lower === "super" || lower === "sub" || lower === "text-top" || lower === "text-bottom" || lower === "middle") {
        style.verticalAlign = lower;
      } else {
        const parsed = length(value);
        if (parsed) style.verticalAlign = parsed.px + parsed.pct * style.lineHeight;
      }
      return;
    }
    case "margin":
    case "margin-inline":
    case "margin-block": {
      applyEdgeShorthand(style, value, "margin", parent, ctx, name);
      return;
    }
    case "margin-top":
    case "margin-right":
    case "margin-bottom":
    case "margin-left": {
      const side = name.split("-")[1] as "top" | "right" | "bottom" | "left";
      if (lower === "auto") {
        (style as unknown as Record<string, boolean>)[`margin${cap(side)}Auto`] = true;
      } else {
        const parsed = length(value);
        if (parsed) {
          (style as unknown as Record<string, Length>)[`margin${cap(side)}`] = parsed;
          (style as unknown as Record<string, boolean>)[`margin${cap(side)}Auto`] = false;
        }
      }
      return;
    }
    case "padding":
    case "padding-inline":
    case "padding-block": {
      applyEdgeShorthand(style, value, "padding", parent, ctx, name);
      return;
    }
    case "padding-top":
    case "padding-right":
    case "padding-bottom":
    case "padding-left": {
      const side = name.split("-")[1] as "top" | "right" | "bottom" | "left";
      const parsed = length(value);
      if (parsed) (style as unknown as Record<string, Length>)[`padding${cap(side)}`] = parsed;
      return;
    }
    case "border": {
      applyBorderSide(style, value, ["top", "right", "bottom", "left"], ctx);
      return;
    }
    case "border-top":
    case "border-right":
    case "border-bottom":
    case "border-left": {
      applyBorderSide(style, value, [name.split("-")[1] as BorderSide], ctx);
      return;
    }
    case "border-width": {
      applyBorderWidths(style, value, ctx);
      return;
    }
    case "border-style": {
      const parts = splitTokens(lower);
      const sides: BorderSide[] = ["top", "right", "bottom", "left"];
      const expanded = expandFour(parts);
      sides.forEach((side, index) => {
        (style as unknown as Record<string, string>)[`border${cap(side)}Style`] = expanded[index];
      });
      return;
    }
    case "border-color": {
      const parts = splitTokens(value);
      const sides: BorderSide[] = ["top", "right", "bottom", "left"];
      const expanded = expandFour(parts);
      sides.forEach((side, index) => {
        const parsed = parseColorValue(expanded[index] ?? "", style.color);
        (style as unknown as Record<string, string | null>)[`border${cap(side)}Color`] = parsed.valid ? parsed.color : style.color;
      });
      return;
    }
    case "border-top-width":
    case "border-right-width":
    case "border-bottom-width":
    case "border-left-width": {
      const side = name.split("-")[1] as BorderSide;
      const parsed = parseBorderWidth(value, ctx);
      if (parsed !== null) {
        (style as unknown as Record<string, number>)[`border${cap(side)}Width`] = parsed;
      }
      return;
    }
    case "border-top-color":
    case "border-right-color":
    case "border-bottom-color":
    case "border-left-color": {
      const side = name.split("-")[1] as BorderSide;
      const parsed = parseColorValue(value, style.color);
      if (parsed.valid) {
        (style as unknown as Record<string, string | null>)[`border${cap(side)}Color`] = parsed.color ?? style.color;
      }
      return;
    }
    case "border-top-style":
    case "border-right-style":
    case "border-bottom-style":
    case "border-left-style": {
      const side = name.split("-")[1] as BorderSide;
      (style as unknown as Record<string, string>)[`border${cap(side)}Style`] = lower;
      return;
    }
    case "border-radius": {
      const parsed = length(value.split("/")[0]);
      if (parsed) style.borderRadius = parsed.px;
      return;
    }
    case "width": {
      const parsed = parseLengthOrAuto(value, { fontSize: style.fontSize, rootFontSize: ctx.rootFontSize });
      if (parsed === "auto") style.width = undefined;
      else if (parsed) style.width = parsed;
      return;
    }
    case "height": {
      const parsed = parseLengthOrAuto(value, { fontSize: style.fontSize, rootFontSize: ctx.rootFontSize });
      if (parsed === "auto") style.height = undefined;
      else if (parsed) style.height = parsed;
      return;
    }
    case "min-width":
    case "max-width":
    case "min-height":
    case "max-height": {
      if (lower === "none" || lower === "auto") {
        (style as unknown as Record<string, Length | undefined>)[camel(name)] = undefined;
      } else {
        const parsed = length(value);
        if (parsed) (style as unknown as Record<string, Length | undefined>)[camel(name)] = parsed;
      }
      return;
    }
    case "box-sizing": {
      if (lower === "border-box" || lower === "content-box") style.boxSizing = lower;
      return;
    }
    case "list-style":
    case "list-style-type":
    case "list-style-position": {
      if (name === "list-style-position") {
        if (lower === "inside" || lower === "outside") style.listStylePosition = lower;
      } else {
        for (const token of splitTokens(lower)) {
          if (token === "inside" || token === "outside") style.listStylePosition = token;
          else if (token === "none" || /^[a-z-]+$/.test(token)) {
            if (!token.startsWith("url(")) style.listStyleType = token;
          }
        }
      }
      return;
    }
    case "break-before":
    case "page-break-before": {
      if (lower === "page" || lower === "always" || lower === "left" || lower === "right" || lower === "avoid") {
        style.breakBefore = lower === "always" ? "page" : lower;
      } else if (lower === "auto" || lower === "avoid-page") {
        style.breakBefore = lower === "avoid-page" ? "avoid" : lower;
      }
      return;
    }
    case "break-after":
    case "page-break-after": {
      if (lower === "page" || lower === "always" || lower === "left" || lower === "right" || lower === "avoid") {
        style.breakAfter = lower === "always" ? "page" : lower;
      } else if (lower === "auto" || lower === "avoid-page") {
        style.breakAfter = lower === "avoid-page" ? "avoid" : lower;
      }
      return;
    }
    case "break-inside":
    case "page-break-inside": {
      if (lower === "auto" || lower === "avoid" || lower === "avoid-page" || lower === "avoid-column") {
        style.breakInside = lower === "auto" ? "auto" : "avoid";
      }
      return;
    }
    case "orphans":
    case "widows": {
      const n = Math.floor(Number(value));
      if (Number.isFinite(n) && n > 0) style[name] = n;
      return;
    }
    case "overflow":
    case "overflow-x":
    case "overflow-y": {
      if (lower === "hidden" || lower === "clip" || lower === "scroll" || lower === "auto") style.overflow = "hidden";
      else if (lower === "visible") style.overflow = "visible";
      return;
    }
    case "direction": {
      if (lower === "rtl" || lower === "ltr") style.direction = lower;
      return;
    }
    case "quotes": {
      style.quotes = value;
      return;
    }
    case "hyphens": {
      style.hyphens = lower;
      return;
    }
    case "content": {
      if (pseudoContentText(value) !== undefined) style.content = pseudoContentText(value);
      return;
    }
    default:
      return;
  }
}

function cap(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function camel(name: string): string {
  return name.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

type BorderSide = "top" | "right" | "bottom" | "left";

function expandFour(parts: string[]): string[] {
  if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
  if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
  if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
  return [parts[0], parts[1], parts[2], parts[3]];
}

function applyEdgeShorthand(
  style: ComputedStyle,
  value: string,
  kind: "margin" | "padding",
  parent: ComputedStyle,
  ctx: Ctx,
  name: string,
) {
  const parts = splitTokens(value);
  if (parts.length === 0) return;
  let expanded = expandFour(parts);
  if (name === "margin-inline") {
    const [a, b] = parts.length === 1 ? [parts[0], parts[0]] : parts;
    expanded = [a, b, a, b];
  } else if (name === "margin-block" || name === "padding-block") {
    const [a, b] = parts.length === 1 ? [parts[0], parts[0]] : parts;
    expanded = [a, b, a, b];
  } else if (name === "padding-inline") {
    const [a, b] = parts.length === 1 ? [parts[0], parts[0]] : parts;
    expanded = [a, b, a, b];
  }
  const sides: BorderSide[] = ["top", "right", "bottom", "left"];
  sides.forEach((side, index) => {
    const token = expanded[index] ?? expanded[expanded.length - 1];
    if (kind === "margin" && token === "auto") {
      (style as unknown as Record<string, boolean>)[`margin${cap(side)}Auto`] = true;
      return;
    }
    const parsed = parseLength(token, {
      fontSize: style.fontSize,
      rootFontSize: ctx.rootFontSize,
      pxScale: 1,
    });
    if (parsed) {
      (style as unknown as Record<string, Length>)[`${kind}${cap(side)}`] = parsed;
      if (kind === "margin") (style as unknown as Record<string, boolean>)[`margin${cap(side)}Auto`] = false;
    }
  });
}

function parseBorderWidth(value: string, ctx: Ctx): number | null {
  const lower = value.trim().toLowerCase();
  if (lower === "thin") return 1;
  if (lower === "medium") return 3;
  if (lower === "thick") return 5;
  const parsed = parseLength(lower, { fontSize: ctx.rootFontSize, rootFontSize: ctx.rootFontSize });
  return parsed ? Math.max(0, parsed.px) : null;
}

function applyBorderSide(style: ComputedStyle, value: string, sides: BorderSide[], ctx: Ctx) {
  let width: number | null = null;
  let styleName: string | null = null;
  let color: string | null | undefined;
  for (const token of splitTokens(value)) {
    const lower = token.toLowerCase();
    if (lower === "none" || lower === "hidden") {
      styleName = "none";
      width = 0;
    } else if (lower === "solid" || lower === "dashed" || lower === "dotted" || lower === "double" || lower === "groove" || lower === "ridge" || lower === "inset" || lower === "outset") {
      styleName = lower;
    } else if (lower === "thin" || lower === "medium" || lower === "thick") {
      width = parseBorderWidth(lower, ctx);
    } else {
      const parsedWidth = parseLength(token, { fontSize: style.fontSize, rootFontSize: ctx.rootFontSize });
      const parsedColor = parseColorValue(token, style.color);
      if (parsedWidth && !parsedColor.valid && /^[+-]?(\d|\.)/.test(token)) {
        width = parsedWidth.px;
      } else if (parsedColor.valid) {
        color = parsedColor.color;
      }
    }
  }
  for (const side of sides) {
    const capSide = cap(side);
    if (width !== null) (style as unknown as Record<string, number>)[`border${capSide}Width`] = width;
    else if (styleName && styleName !== "none" && (style as unknown as Record<string, number>)[`border${capSide}Width`] === 0) {
      (style as unknown as Record<string, number>)[`border${capSide}Width`] = 1;
    }
    if (styleName !== null) (style as unknown as Record<string, string>)[`border${capSide}Style`] = styleName;
    if (color !== undefined) (style as unknown as Record<string, string | null>)[`border${capSide}Color`] = color;
  }
}

function applyBorderWidths(style: ComputedStyle, value: string, ctx: Ctx) {
  const parts = splitTokens(value);
  const expanded = expandFour(parts);
  const sides: BorderSide[] = ["top", "right", "bottom", "left"];
  sides.forEach((side, index) => {
    const parsed = parseBorderWidth(expanded[index] ?? "medium", ctx);
    if (parsed !== null) {
      (style as unknown as Record<string, number>)[`border${cap(side)}Width`] = parsed;
    }
  });
}

function parseBackgroundShorthand(value: string, currentColor: string): string | null | undefined {
  const lower = value.trim().toLowerCase();
  if (lower === "none" || lower === "transparent") return null;
  if (lower === "inherit") return undefined;
  // Try each token and the whole value (functions can have spaces).
  const direct = parseColorValue(value, currentColor);
  if (direct.valid) return direct.color;
  for (const token of splitTokens(value)) {
    const parsed = parseColorValue(token, currentColor);
    if (parsed.valid) return parsed.color;
  }
  return undefined;
}

function parseDisplay(value: string): ComputedStyle["display"] | null {
  const text = value.trim().toLowerCase();
  switch (text) {
    case "block":
    case "inline":
    case "inline-block":
    case "list-item":
    case "table":
    case "table-row":
    case "table-cell":
    case "table-caption":
    case "none":
      return text;
    case "table-row-group":
    case "table-header-group":
    case "table-footer-group":
      return text;
    case "flex":
    case "grid":
    case "flow-root":
    case "inline-flex":
    case "inline-grid":
      return "block";
    case "inline-table":
      return "table";
    case "contents":
      return "inline";
    default:
      return null;
  }
}

function parseWeight(value: string, parentWeight: number): number | null {
  if (value === "normal") return 400;
  if (value === "bold") return 700;
  if (value === "bolder") {
    if (parentWeight < 350) return 400;
    if (parentWeight < 550) return 700;
    return 900;
  }
  if (value === "lighter") {
    if (parentWeight < 550) return 100;
    if (parentWeight < 750) return 400;
    return 700;
  }
  const n = Number(value);
  if (Number.isFinite(n) && n >= 1 && n <= 1000) return n;
  return null;
}

function parseFontSize(value: string, parentSize: number, ctx: Ctx): number | null {
  const text = value.trim().toLowerCase();
  const keyword: Record<string, number> = {
    "xx-small": 0.6,
    "x-small": 0.7,
    small: 0.8,
    medium: 1,
    large: 1.2,
    "x-large": 1.5,
    "xx-large": 2,
    smaller: 0.85,
    larger: 1.2,
  };
  if (text in keyword) return Math.max(1, parentSize * keyword[text]);
  const parsed = parseLength(text, {
    fontSize: parentSize,
    rootFontSize: ctx.rootFontSize,
    // Font sizes in absolute units follow the reader's font-size setting.
    pxScale: ctx.pxScale,
  });
  if (!parsed) return null;
  const size = parsed.pct > 0 ? parentSize * parsed.pct : parsed.px;
  return size > 0 ? size : null;
}

function applyFontShorthand(style: ComputedStyle, raw: string, parent: ComputedStyle, ctx: Ctx) {
  const tokens = splitFontTokens(raw);
  let i = 0;
  for (; i < tokens.length; i += 1) {
    const token = tokens[i].toLowerCase();
    if (token === "italic" || token === "oblique") style.fontStyle = "italic";
    else if (token === "normal" || token === "small-caps") {
      if (token === "small-caps") style.fontVariant = "small-caps";
    } else if (token === "bold" || token === "bolder" || token === "lighter" || /^\d{3}$/.test(token)) {
      const weight = parseWeight(token, parent.fontWeight);
      if (weight !== null) style.fontWeight = weight;
    } else if (token === "caption" || token === "icon" || token === "menu" || token === "message-box" || token === "small-caption" || token === "status-bar") {
      // system font keywords: keep inherited
    } else {
      break;
    }
  }
  if (i >= tokens.length) return;
  const sizeToken = tokens[i];
  const slash = sizeToken.indexOf("/");
  const sizeText = slash >= 0 ? sizeToken.slice(0, slash) : sizeToken;
  const size = parseFontSize(sizeText, parent.fontSize, ctx);
  if (size !== null) {
    style.fontSize = size;
    if (slash >= 0) {
      const lh = sizeToken.slice(slash + 1);
      const num = Number(lh);
      if (Number.isFinite(num) && num > 0) style.lineHeight = size * num;
      else {
        const parsed = parseLength(lh, { fontSize: size, rootFontSize: ctx.rootFontSize });
        if (parsed) style.lineHeight = parsed.pct > 0 ? size * parsed.pct : parsed.px;
      }
    }
    i += 1;
    if (i < tokens.length && tokens[i].toLowerCase() === "/") {
      i += 1;
      if (i < tokens.length) {
        const lh = tokens[i];
        const num = Number(lh);
        if (Number.isFinite(num) && num > 0) style.lineHeight = size * num;
        else {
          const parsed = parseLength(lh, { fontSize: size, rootFontSize: ctx.rootFontSize });
          if (parsed) style.lineHeight = parsed.pct > 0 ? size * parsed.pct : parsed.px;
        }
        i += 1;
      }
    }
    if (i < tokens.length) style.fontFamily = tokens.slice(i).join(" ");
  }
}

function inheritProperty(style: ComputedStyle, name: string, parent: ComputedStyle, ctx: Ctx) {
  switch (name) {
    case "color": style.color = parent.color; break;
    case "font-size": style.fontSize = parent.fontSize; break;
    case "line-height": style.lineHeight = parent.lineHeight; style.lineHeightRatio = parent.lineHeightRatio; break;
    case "font-weight": style.fontWeight = parent.fontWeight; break;
    case "font-style": style.fontStyle = parent.fontStyle; break;
    case "font-family": style.fontFamily = parent.fontFamily; break;
    case "text-align": style.textAlign = parent.textAlign; break;
    case "text-indent": style.textIndent = parent.textIndent; break;
    case "white-space": style.whiteSpace = parent.whiteSpace; break;
    case "letter-spacing": style.letterSpacing = parent.letterSpacing; break;
    case "visibility": style.visibility = parent.visibility; break;
    case "list-style-type": style.listStyleType = parent.listStyleType; break;
    case "direction": style.direction = parent.direction; break;
    case "display": style.display = parent.display; break;
    default: break;
  }
}

function initialProperty(style: ComputedStyle, name: string, ctx: Ctx) {
  switch (name) {
    case "display": style.display = "inline"; break;
    case "color": style.color = ctx.defaultColor; break;
    case "background-color": style.backgroundColor = null; break;
    case "font-size": style.fontSize = ctx.rootFontSize; break;
    case "line-height": style.lineHeight = ctx.rootLineHeight; style.lineHeightRatio = ctx.settings.lineHeight; break;
    case "font-weight": style.fontWeight = 400; break;
    case "font-style": style.fontStyle = "normal"; break;
    case "text-align": style.textAlign = "start"; break;
    case "text-indent": style.textIndent = ZERO; break;
    case "white-space": style.whiteSpace = "normal"; break;
    case "letter-spacing": style.letterSpacing = 0; break;
    case "visibility": style.visibility = "visible"; break;
    case "margin-top": case "margin-right": case "margin-bottom": case "margin-left":
      (style as unknown as Record<string, Length>)[camel(name)] = ZERO; break;
    case "padding-top": case "padding-right": case "padding-bottom": case "padding-left":
      (style as unknown as Record<string, Length>)[camel(name)] = ZERO; break;
    case "width": case "height": (style as unknown as Record<string, Length | undefined>)[camel(name)] = undefined; break;
    default: break;
  }
}

function splitTokens(value: string): string[] {
  const out: string[] = [];
  let start = -1;
  let paren = 0;
  let quote = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (start < 0) start = i;
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    if (/\s/.test(ch) && paren === 0) {
      if (start >= 0) {
        out.push(value.slice(start, i));
        start = -1;
      }
    } else if (start < 0) {
      start = i;
    }
  }
  if (start >= 0) out.push(value.slice(start));
  return out;
}

function splitFontTokens(value: string): string[] {
  // Keep slash-separated size/line-height as one token even with spaces.
  const out: string[] = [];
  let current = "";
  let paren = 0;
  let quote = "";
  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    if (/\s/.test(ch) && paren === 0) {
      // Join a slash that follows after spaces (size / line-height).
      if (current.endsWith("/")) {
        continue;
      }
      flush();
    } else {
      current += ch;
    }
  }
  flush();
  return out;
}

function pseudoContentText(value: string): string | undefined {
  const text = value.trim();
  const lower = text.toLowerCase();
  if (!text || lower === "none" || lower === "normal") return "";
  let out = "";
  for (const token of splitTokens(text)) {
    const t = token.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      out += t.slice(1, -1).replace(/\\(["'\\])/g, "$1");
    } else if (t === "open-quote") out += "“";
    else if (t === "close-quote") out += "”";
    else if (t === "no-open-quote" || t === "no-close-quote") continue;
    else if (t.startsWith("attr(")) {
      const name = t.slice(5, -1).trim().toLowerCase();
      // Filled in by the caller if needed; attr() alone renders empty here.
      void name;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public entry: parse + cascade + styled tree

export interface StyledChapter {
  fontFaces: RuleSet["fontFaces"];
  rules: RuleSet["rules"];
  body: StyledElement;
}

export function computeStyledChapter(
  root: StyleNode,
  sheets: readonly string[],
  settings: StyleSettings,
  palette: Palette,
  env: StyleEnv,
): StyledChapter {
  const rules = compileSheets(sheets, env);
  const ctx: Ctx = {
    rootFontSize: settings.fontSize,
    pxScale: settings.fontSize / 16,
    rootLineHeight: Math.max(1, settings.fontSize * settings.lineHeight),
    defaultColor: palette.foreground,
    settings,
    palette,
    themeDark: env.colorScheme === "dark" || palette.background === "#131316",
  };
  const base = baseStyle(ctx);
  const styles = new Map<StyleNode, ComputedStyle>();
  const pseudoStyles = new Map<StyleNode, { before?: ComputedStyle; after?: ComputedStyle }>();
  const stylesheets = rules;
  interface CachedElementStyle {
    style: ComputedStyle;
    vars: Map<string, string>;
    before: ComputedStyle | null;
    after: ComputedStyle | null;
  }

  function visit(
    node: StyleNode,
    parentStyle: ComputedStyle,
    parentVars: Map<string, string>,
    siblingCache?: Map<string, CachedElementStyle>,
  ): void {
    if (node.type !== "element") return;
    let style = parentStyle;
    let nodeVars = parentVars;
    if (node.tag === "#document") {
      style = base;
    } else {
      const cacheable =
        !!siblingCache && rules.cacheSiblings && !hasNodeAttrs(node);
      const cached = cacheable ? siblingCache!.get(node.tag) : undefined;
      if (cached) {
        style = cached.style;
        nodeVars = cached.vars;
        styles.set(node, style);
        if (cached.before || cached.after) {
          pseudoStyles.set(node, {
            ...(cached.before ? { before: cached.before } : {}),
            ...(cached.after ? { after: cached.after } : {}),
          });
        }
      } else {
        const varsOut = { value: parentVars };
        style = computeElementStyle(
          node,
          parentStyle,
          stylesheets.index,
          ctx,
          null,
          parentVars,
          varsOut,
        );
        nodeVars = varsOut.value;
        styles.set(node, style);
        const before = computePseudoIfAny(
          node,
          style,
          "before",
          rules.index,
          ctx,
          parentVars,
        );
        const after = computePseudoIfAny(
          node,
          style,
          "after",
          rules.index,
          ctx,
          parentVars,
        );
        if (before || after) {
          pseudoStyles.set(node, {
            ...(before ? { before } : {}),
            ...(after ? { after } : {}),
          });
        }
        if (cacheable) {
          siblingCache!.set(node.tag, { style, vars: nodeVars, before, after });
        }
      }
    }
    const childCache =
      rules.cacheSiblings && node.children.length > 1
        ? new Map<string, CachedElementStyle>()
        : undefined;
    for (const child of node.children) {
      visit(child, style, nodeVars, childCache);
    }
  }
  visit(root, base, EMPTY_VARS);

  function buildNode(node: StyleNode, inherited: ComputedStyle): StyledNode | null {
    if (node.type === "text") return { type: "text", text: node.text ?? "", style: inherited };
    const style = node.tag === "#document" ? inherited : styles.get(node) ?? inherited;
    if (style.display === "none") return null;
    const children: StyledNode[] = [];
    const before = pseudoStyles.get(node)?.before;
    if (before && before.content && before.display !== "none") {
      children.push({ type: "text", text: before.content, style: before });
    }
    for (const child of node.children) {
      const builtChild = buildNode(child, style);
      if (builtChild) children.push(builtChild);
    }
    const after = pseudoStyles.get(node)?.after;
    if (after && after.content && after.display !== "none") {
      children.push({ type: "text", text: after.content, style: after });
    }
    return { type: "element", tag: node.tag, attrs: node.attrs, style, children };
  }

  const findBody = (node: StyleNode): StyleNode | null => findTag(node, "body");
  const bodyNode = findBody(root) ?? root;
  const built = buildNode(bodyNode, base);
  // Build with the correct inherited style: body's children inherit body style.
  const bodyStyle = styles.get(bodyNode) ?? base;
  const builtBody: StyledElement =
    built && built.type === "element"
      ? built
      : { type: "element", tag: bodyNode.tag, attrs: bodyNode.attrs, style: bodyStyle, children: [] };

  return {
    fontFaces: rules.fontFaces,
    rules: rules.rules,
    body: builtBody,
  };
}

function findTag(node: StyleNode, tag: string): StyleNode | null {
  if (node.type !== "element") return null;
  if (node.tag === tag) return node;
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const found = findTag(child, tag);
    if (found) return found;
  }
  return null;
}

function computePseudoIfAny(
  node: StyleNode,
  parentStyle: ComputedStyle,
  pseudo: "before" | "after",
  rules: RuleIndex,
  ctx: Ctx,
  parentVars?: Map<string, string>,
): ComputedStyle | null {
  if (rules.pseudoRules[pseudo] === 0) return null;
  // Check whether any rule matches this pseudo before doing the full apply.
  const consider = (list: readonly IndexedRule[] | undefined): boolean => {
    if (!list) return false;
    for (const entry of list) {
      if (entry.selector.pseudoElement !== pseudo) continue;
      if (matchSelector(node, entry.selector, true) !== null) return true;
    }
    return false;
  };
  let matched = consider(rules.universal) ||
    consider(rules.byTag.get(node.tag)) ||
    (!!node.attrs.id && consider(rules.byId.get(node.attrs.id)));
  if (!matched) {
    for (const name of nodeClassList(node)) {
      if (consider(rules.byClass.get(name))) {
        matched = true;
        break;
      }
    }
  }
  if (!matched) return null;
  return computeElementStyle(node, parentStyle, rules, ctx, pseudo, parentVars);
}

/** Simple helper to convert an inline CSS font-family list for nsh Text. */
export function textFontFamily(style: ComputedStyle): string | undefined {
  const resolved = resolveFontList(style.fontFamily || undefined);
  return resolved || undefined;
}
