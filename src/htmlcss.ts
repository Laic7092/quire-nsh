// Turns an EPUB chapter's XHTML + CSS into the simple semantic HTML that the
// native `TextView` understands. A book's CSS is mostly used for things the
// reader already handles (fonts, margins, sizes), but a few rules change what
// the text means: hidden elements, bold/italic, underlines, superscripts,
// alignment, colours and highlights. This module parses the HTML, cascades a
// deliberately small CSS subset and writes the result back as plain tags that
// `TextView.parseHtml`/`TextView` render natively.

import {
  mediaMatches,
  matchSelector,
  parseDeclarations,
  parseSelectorList,
  parseStyleSheet,
  type CssDeclaration,
  type CssRule,
  type ParsedSelector,
  type StyleNode,
} from "./css";
import { decodeEntities, escapeAttr } from "./text";

export type StyleSource =
  | { kind: "inline"; text: string; media?: string }
  | { kind: "link"; href: string; media?: string };

export interface ParsedChapter {
  root: StyleNode;
  /** Stylesheet sources in document order (linked and inline). */
  sources: StyleSource[];
}

export interface RenderedChapter {
  html: string;
  sources: StyleSource[];
}

interface Computed {
  display: string;
  hidden: boolean;
  weight: number;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  va: "super" | "sub" | null;
  fontSize: number;
  /** The parent's computed font size, for deciding whether text is small. */
  parentFontSize: number;
  color: string | null;
  background: string | null;
  align: "left" | "center" | "right" | "justify" | null;
  whiteSpace: "normal" | "pre";
}

interface Emitted {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  va: "super" | "sub" | null;
  small: boolean;
  highlight: boolean;
}

interface CompiledRule {
  rule: CssRule;
  selectors: ParsedSelector[];
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "title", "textarea"]);

const MAX_TREE_DEPTH = 160;
const MAX_TREE_NODES = 120000;

const SKIPPED_TAGS = new Set([
  "style",
  "link",
  "script",
  "title",
  "meta",
  "base",
  "noscript",
  "template",
  "svg",
]);

const BLOCK_TAGS = new Set([
  "html",
  "body",
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "nav",
  "address",
  "fieldset",
  "form",
  "hr",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "details",
  "summary",
  "center",
]);

const KEEP_BLOCK_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "details",
  "summary",
  "hr",
]);

const P_CLOSERS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "div",
  "dl",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

const BLOCK_BOUNDARIES = new Set([
  "body",
  "div",
  "section",
  "article",
  "blockquote",
  "table",
  "ul",
  "ol",
  "dl",
  "p",
]);

/** Parses an XHTML/HTML chapter into a small DOM, collecting style sources. */
export function parseChapter(xhtml: string): ParsedChapter {
  const root: StyleNode = {
    type: "element",
    tag: "#document",
    attrs: {},
    children: [],
    parent: null,
  };
  const sources: StyleSource[] = [];
  const stack: StyleNode[] = [root];
  const html = xhtml.replace(/^\ufeff/, "");
  let i = 0;

  const current = () => stack[stack.length - 1];
  let nodeCount = 0;
  const append = (node: StyleNode) => {
    if (nodeCount >= MAX_TREE_NODES) return;
    const parent = current();
    node.parent = parent;
    parent.children.push(node);
    nodeCount += 1;
  };
  const appendText = (text: string, decode = true) => {
    if (!text) return;
    const value = decode ? decodeEntities(text) : text;
    if (!value) return;
    append({ type: "text", tag: "", attrs: {}, text: value, children: [], parent: null });
  };

  while (i < html.length) {
    if (html[i] !== "<") {
      const next = html.indexOf("<", i);
      const end = next < 0 ? html.length : next;
      appendText(html.slice(i, end));
      i = end;
      continue;
    }

    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", i)) {
      const end = html.indexOf("]]>", i + 9);
      const stop = end < 0 ? html.length : end;
      appendText(html.slice(i + 9, stop), false);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<!", i)) {
      i = skipDeclaration(html, i + 2);
      continue;
    }
    if (html.startsWith("<?", i)) {
      const end = html.indexOf("?>", i + 2);
      i = end < 0 ? html.length : end + 2;
      continue;
    }
    if (html[i + 1] === "/") {
      const tag = readTagName(html, i + 2);
      const close = html.indexOf(">", i + 2);
      i = close < 0 ? html.length : close + 1;
      if (!tag) continue;
      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (stack[index].tag === tag) {
          stack.length = index;
          break;
        }
      }
      continue;
    }

    const tagMatch = readTagName(html, i + 1);
    if (!tagMatch) {
      appendText("<");
      i += 1;
      continue;
    }
    const tag = tagMatch;
    const parsed = readTag(html, i + 1 + tag.length);
    if (!parsed) {
      appendText("<");
      i += 1;
      continue;
    }
    i = parsed.end;

    if (tag === "style") {
      const raw = readRawText(html, i, "style");
      i = raw.end;
      if (mediaMatches(parsed.attrs.media)) {
        sources.push({
          kind: "inline",
          text: unwrapCdata(raw.text),
          ...(parsed.attrs.media ? { media: parsed.attrs.media } : {}),
        });
      }
      continue;
    }
    if (tag === "link") {
      const rel = (parsed.attrs.rel ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("stylesheet") && parsed.attrs.href && mediaMatches(parsed.attrs.media)) {
        sources.push({
          kind: "link",
          href: parsed.attrs.href,
          ...(parsed.attrs.media ? { media: parsed.attrs.media } : {}),
        });
      }
      continue;
    }
    if (RAW_TEXT_TAGS.has(tag)) {
      const raw = readRawText(html, i, tag);
      i = raw.end;
      if (tag === "textarea" && current().tag !== "head") {
        appendText(raw.text);
      }
      continue;
    }
    if (SKIPPED_TAGS.has(tag)) {
      if (parsed.selfClosing || VOID_TAGS.has(tag)) continue;
      const end = findMatchingClose(html, i, tag);
      if (end >= 0) i = end;
      continue;
    }

    if (!parsed.selfClosing) {
      closeImplicit(stack, tag);
    }
    // Malformed documents can nest tags forever; stop nesting at a depth
    // where recursive style/layout walks remain safe. Content below keeps
    // flowing into the current parent instead of creating a deeper node.
    if (stack.length >= MAX_TREE_DEPTH || nodeCount >= MAX_TREE_NODES) continue;
    const node: StyleNode = {
      type: "element",
      tag,
      attrs: parsed.attrs,
      children: [],
      parent: null,
    };
    append(node);
    if (!VOID_TAGS.has(tag) && !parsed.selfClosing) stack.push(node);
  }

  return { root, sources };
}

function unwrapCdata(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function readTagName(html: string, start: number): string | null {
  const first = html[start];
  if (!first || !/[A-Za-z]/.test(first)) return null;
  let i = start + 1;
  while (i < html.length && /[A-Za-z0-9:_-]/.test(html[i])) i += 1;
  return html.slice(start, i).toLowerCase();
}

function readTag(
  html: string,
  start: number,
): { attrs: Record<string, string>; selfClosing: boolean; end: number } | null {
  const attrs: Record<string, string> = {};
  let i = start;
  let selfClosing = false;
  while (i < html.length) {
    i = skipHtmlSpace(html, i);
    if (i >= html.length) return null;
    if (html[i] === ">") return { attrs, selfClosing, end: i + 1 };
    if (html[i] === "/" && html[i + 1] === ">") {
      return { attrs, selfClosing: true, end: i + 2 };
    }
    const nameStart = i;
    while (i < html.length && !/[\s=/>]/.test(html[i])) i += 1;
    const name = html.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    i = skipHtmlSpace(html, i);
    let value = "";
    if (html[i] === "=") {
      i = skipHtmlSpace(html, i + 1);
      if (html[i] === '"' || html[i] === "'") {
        const quote = html[i];
        const end = html.indexOf(quote, i + 1);
        if (end < 0) return null;
        value = html.slice(i + 1, end);
        i = end + 1;
      } else {
        const valueStart = i;
        while (i < html.length && !/[\s>]/.test(html[i])) i += 1;
        value = html.slice(valueStart, i);
      }
    }
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return null;
}

function skipHtmlSpace(html: string, start: number): number {
  let i = start;
  while (i < html.length && /\s/.test(html[i])) i += 1;
  return i;
}

function skipDeclaration(html: string, start: number): number {
  const end = html.indexOf(">", start);
  return end < 0 ? html.length : end + 1;
}

function readRawText(
  html: string,
  start: number,
  tag: string,
): { text: string; end: number } {
  const lower = html.toLowerCase();
  const needle = `</${tag}`;
  const at = lower.indexOf(needle, start);
  const close = at < 0 ? html.length : at;
  const text = html.slice(start, close);
  if (at < 0) return { text, end: html.length };
  const gt = html.indexOf(">", at + needle.length);
  return { text, end: gt < 0 ? html.length : gt + 1 };
}

function findMatchingClose(html: string, start: number, tag: string): number {
  const lower = html.toLowerCase();
  const needleOpen = `<${tag}`;
  const needleClose = `</${tag}`;
  let depth = 1;
  let i = start;
  while (i < lower.length) {
    const nextOpen = lower.indexOf(needleOpen, i);
    const nextClose = lower.indexOf(needleClose, i);
    if (nextClose < 0) return -1;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const after = lower[nextOpen + needleOpen.length] ?? "";
      if (after && /[A-Za-z0-9:-]/.test(after)) {
        i = nextOpen + needleOpen.length;
        continue;
      }
      const gt = html.indexOf(">", nextOpen);
      if (gt < 0) return -1;
      if (!lower.slice(nextOpen, gt + 1).trim().endsWith("/>")) depth += 1;
      i = gt + 1;
    } else {
      const after = lower[nextClose + needleClose.length] ?? "";
      if (after && /[A-Za-z0-9:-]/.test(after)) {
        i = nextClose + needleClose.length;
        continue;
      }
      const gt = html.indexOf(">", nextClose);
      if (gt < 0) return -1;
      depth -= 1;
      if (depth === 0) return gt + 1;
      i = gt + 1;
    }
  }
  return -1;
}

function closeImplicit(stack: StyleNode[], tag: string) {
  const popWhileTop = (name: string) => {
    while (stack.length > 1 && stack[stack.length - 1].tag === name) stack.pop();
  };
  const closeThrough = (targets: Set<string>, boundaries: Set<string>) => {
    for (let index = stack.length - 1; index > 0; index -= 1) {
      const name = stack[index].tag;
      if (targets.has(name)) {
        stack.length = index;
        return;
      }
      if (boundaries.has(name)) return;
    }
  };
  if (P_CLOSERS.has(tag)) {
    for (let index = stack.length - 1; index > 0; index -= 1) {
      const name = stack[index].tag;
      if (name === "p") {
        stack.length = index;
        break;
      }
      if (BLOCK_BOUNDARIES.has(name)) break;
    }
  }
  if (tag === "li") closeThrough(new Set(["li"]), new Set(["ul", "ol", "menu"]));
  if (tag === "dt" || tag === "dd") {
    closeThrough(new Set(["dt", "dd"]), new Set(["dl"]));
  }
  if (tag === "tr") {
    closeThrough(new Set(["tr"]), new Set(["table", "tbody", "thead", "tfoot"]));
  }
  if (tag === "td" || tag === "th") {
    closeThrough(new Set(["td", "th"]), new Set(["tr", "table", "tbody", "thead", "tfoot"]));
  }
  if (tag === "option") popWhileTop("option");
}

/** Renders the parsed chapter body with the given stylesheets (or inline ones). */
export function renderChapter(parsed: ParsedChapter, sheets?: string[]): string {
  const css =
    sheets ??
    parsed.sources
      .filter((source): source is Extract<StyleSource, { kind: "inline" }> => source.kind === "inline")
      .map((source) => source.text);
  const rules = compileSheets(css);
  const computed = new Map<StyleNode, Computed>();
  computeTree(parsed.root, defaultStyle(), rules, computed);

  const body = findBody(parsed.root) ?? parsed.root;
  const bodyStyle = computed.get(body) ?? defaultStyle();
  if (bodyStyle.hidden || bodyStyle.display === "none") return "";
  const baseColor = bodyStyle.color;
  const baseBackground = bodyStyle.background;
  const emitted: Emitted = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    va: null,
    small: false,
    highlight: false,
  };
  return serializeChildren(
    body,
    bodyStyle,
    emitted,
    computed,
    rules,
    baseColor,
    baseBackground,
  );
}

/** Parses and renders a chapter in one call (inline `<style>` only). */
export function renderChapterHtml(xhtml: string): string {
  return renderChapter(parseChapter(xhtml));
}

function compileSheets(sheets: string[]): CompiledRule[] {
  const out: CompiledRule[] = [];
  let order = 0;
  for (const css of sheets) {
    const sheet = parseStyleSheet(css);
    for (const rule of sheet.rules) {
      rule.order = order;
      order += 1;
      const selectors = parseSelectorList(rule.selectors);
      if (selectors.length > 0) out.push({ rule, selectors });
    }
  }
  return out;
}

function findBody(root: StyleNode): StyleNode | null {
  if (root.tag === "body") return root;
  for (const child of root.children) {
    if (child.type !== "element") continue;
    const found = findBody(child);
    if (found) return found;
  }
  return null;
}

function defaultStyle(): Computed {
  return {
    display: "block",
    hidden: false,
    weight: 400,
    italic: false,
    underline: false,
    strike: false,
    va: null,
    fontSize: 16,
    parentFontSize: 16,
    color: null,
    background: null,
    align: null,
    whiteSpace: "normal",
  };
}

function inheritStyle(parent: Computed): Computed {
  return {
    display: "inline",
    hidden: false,
    weight: parent.weight,
    italic: parent.italic,
    underline: parent.underline,
    strike: parent.strike,
    va: null,
    fontSize: parent.fontSize,
    parentFontSize: parent.fontSize,
    color: parent.color,
    background: parent.background,
    align: parent.align,
    whiteSpace: parent.whiteSpace,
  };
}

function computeTree(
  node: StyleNode,
  parentStyle: Computed,
  rules: CompiledRule[],
  out: Map<StyleNode, Computed>,
) {
  if (node.type !== "element") return;
  const style = node.tag === "#document" ? parentStyle : computeStyle(node, parentStyle, rules);
  out.set(node, style);
  for (const child of node.children) {
    if (child.type === "element") computeTree(child, style, rules, out);
  }
}

function computeStyle(
  node: StyleNode,
  parent: Computed,
  rules: CompiledRule[],
): Computed {
  const style = uaStyle(node, parent);
  type Entry = { decl: CssDeclaration; spec: number; order: number };
  const entries: Entry[] = [];
  for (const compiled of rules) {
    let best: number | null = null;
    for (const selector of compiled.selectors) {
      const spec = matchSelector(node, selector);
      if (spec !== null && (best === null || spec > best)) best = spec;
    }
    if (best === null) continue;
    compiled.rule.declarations.forEach((decl, index) => {
      entries.push({
        decl,
        spec: best!,
        order: compiled.rule.order * 4096 + index,
      });
    });
  }
  if (node.attrs.style) {
    parseDeclarations(node.attrs.style).forEach((decl, index) => {
      entries.push({ decl, spec: 100_000, order: 1_000_000_000 + index });
    });
  }
  entries.sort((a, b) => {
    const ai = a.decl.important ? 1 : 0;
    const bi = b.decl.important ? 1 : 0;
    if (ai !== bi) return ai - bi;
    if (a.spec !== b.spec) return a.spec - b.spec;
    return a.order - b.order;
  });
  for (const entry of entries) {
    applyDeclaration(style, entry.decl, parent);
  }
  return style;
}

function uaStyle(node: StyleNode, parent: Computed): Computed {
  const style = inheritStyle(parent);
  const tag = node.tag;
  const block = BLOCK_TAGS.has(tag);
  style.display = tag === "li" ? "list-item" : block ? "block" : "inline";
  if (tag === "table") style.display = "table";
  else if (tag === "tr") style.display = "table-row";
  else if (tag === "td" || tag === "th") style.display = "table-cell";
  else if (tag === "img") style.display = "inline-block";

  switch (tag) {
    case "strong":
    case "b":
      if (style.weight < 600) style.weight = 700;
      break;
    case "em":
    case "i":
    case "cite":
    case "var":
    case "dfn":
      style.italic = true;
      break;
    case "u":
    case "ins":
      style.underline = true;
      break;
    case "s":
    case "strike":
    case "del":
      style.strike = true;
      break;
    case "sup":
      style.va = "super";
      style.fontSize = Math.max(1, style.fontSize * 0.75);
      break;
    case "sub":
      style.va = "sub";
      style.fontSize = Math.max(1, style.fontSize * 0.75);
      break;
    case "small":
      style.fontSize = Math.max(1, style.fontSize * 0.85);
      break;
    case "big":
      style.fontSize *= 1.15;
      break;
    case "mark":
      style.background = "#fde68a";
      break;
    case "pre":
      style.whiteSpace = "pre";
      break;
    case "center":
      style.align = "center";
      break;
    case "h1":
      style.weight = 700;
      style.fontSize *= 2;
      break;
    case "h2":
      style.weight = 700;
      style.fontSize *= 1.5;
      break;
    case "h3":
      style.weight = 700;
      style.fontSize *= 1.3;
      break;
    case "h4":
      style.weight = 700;
      style.fontSize *= 1.15;
      break;
    case "h5":
      style.weight = 700;
      break;
    case "h6":
      style.weight = 700;
      style.fontSize *= 0.9;
      break;
    default:
      break;
  }

  if (node.attrs.align) {
    const align = node.attrs.align.trim().toLowerCase();
    if (align === "center" || align === "right" || align === "left") style.align = align;
  }
  if ((tag === "font" || tag === "span") && node.attrs.color) {
    const color = cleanColor(node.attrs.color, style.color);
    if (color !== undefined) style.color = color;
  }
  if ("hidden" in node.attrs) {
    style.display = "none";
  }
  return style;
}

function applyDeclaration(style: Computed, decl: CssDeclaration, parent: Computed) {
  const name = decl.name;
  const raw = decl.value.trim();
  const value = raw.toLowerCase();
  if (!raw) return;
  if (value === "inherit") {
    switch (name) {
      case "display":
        return;
      case "color":
        style.color = parent.color;
        return;
      case "font-weight":
        style.weight = parent.weight;
        return;
      case "font-style":
        style.italic = parent.italic;
        return;
      case "font-size":
        style.fontSize = parent.fontSize;
        return;
      case "text-align":
        style.align = parent.align;
        return;
      default:
        return;
    }
  }
  if (value === "initial" || value === "unset") return;

  switch (name) {
    case "display": {
      const display = parseDisplay(value);
      if (display) style.display = display;
      return;
    }
    case "visibility": {
      if (value === "hidden" || value === "collapse") style.hidden = true;
      else if (value === "visible") style.hidden = false;
      return;
    }
    case "font-weight": {
      const weight = parseWeight(value, parent.weight);
      if (weight !== null) style.weight = weight;
      return;
    }
    case "font-style": {
      if (value === "italic" || value.startsWith("oblique")) style.italic = true;
      else if (value === "normal") style.italic = false;
      return;
    }
    case "font-size": {
      const size = parseFontSize(value, parent.fontSize);
      if (size !== null) style.fontSize = size;
      return;
    }
    case "font": {
      applyFontShorthand(style, raw, parent);
      return;
    }
    case "color": {
      if (value === "currentcolor") {
        // Already inherited; `currentColor` means the element's own color.
        return;
      }
      const color = cleanColor(raw, null);
      if (color !== undefined) style.color = color;
      return;
    }
    case "background-color":
    case "background": {
      const color = parseBackground(raw);
      if (color !== undefined) style.background = color;
      return;
    }
    case "text-align": {
      if (value === "center") style.align = "center";
      else if (value === "right" || value === "end") style.align = "right";
      else if (value === "left" || value === "start") style.align = "left";
      else if (value === "justify") style.align = "justify";
      return;
    }
    case "text-decoration":
    case "text-decoration-line": {
      if (value.split(/\s+/).includes("none")) {
        style.underline = false;
        style.strike = false;
      } else {
        const parts = value.split(/\s+/);
        if (parts.includes("underline")) style.underline = true;
        if (parts.includes("line-through")) style.strike = true;
      }
      return;
    }
    case "vertical-align": {
      if (value === "super") style.va = "super";
      else if (value === "sub") style.va = "sub";
      else style.va = null;
      return;
    }
    case "white-space": {
      if (value === "pre" || value === "pre-wrap" || value === "pre-line" || value === "break-spaces") {
        style.whiteSpace = "pre";
      } else if (value === "normal" || value === "nowrap") {
        style.whiteSpace = "normal";
      }
      return;
    }
    default:
      return;
  }
}

function parseDisplay(value: string): string | null {
  if (
    value === "block" ||
    value === "inline" ||
    value === "inline-block" ||
    value === "list-item" ||
    value === "table" ||
    value === "table-row" ||
    value === "table-cell" ||
    value === "table-caption" ||
    value === "none"
  ) {
    return value;
  }
  if (
    value === "flex" ||
    value === "grid" ||
    value === "flow-root" ||
    value === "inline-flex" ||
    value === "inline-grid"
  ) {
    return "block";
  }
  if (value === "inline-table") return "table";
  if (value === "contents") return "inline";
  return null;
}

function parseWeight(value: string, parentWeight: number): number | null {
  const text = value.trim().toLowerCase();
  if (text === "normal") return 400;
  if (text === "bold") return 700;
  if (text === "bolder") {
    if (parentWeight < 350) return 400;
    if (parentWeight < 550) return 700;
    return 900;
  }
  if (text === "lighter") {
    if (parentWeight < 550) return 100;
    if (parentWeight < 750) return 400;
    return 700;
  }
  const n = Number(text);
  if (Number.isFinite(n) && n >= 1 && n <= 1000) return n;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return Math.max(1, Math.min(1000, num));
  }
  return null;
}

function parseFontSize(value: string, parentSize: number): number | null {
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
  const match = text.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|pt|pc|in|cm|mm|em|rem|%|ex|ch)$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  const unit = match[2];
  let size: number;
  switch (unit) {
    case "px":
      size = n;
      break;
    case "pt":
      size = n * (4 / 3);
      break;
    case "pc":
      size = n * 16;
      break;
    case "in":
      size = n * 96;
      break;
    case "cm":
      size = n * 37.795_275_6;
      break;
    case "mm":
      size = n * 3.779_527_56;
      break;
    case "em":
      size = parentSize * n;
      break;
    case "rem":
      size = 16 * n;
      break;
    case "%":
      size = parentSize * (n / 100);
      break;
    case "ex":
      size = parentSize * n * 0.5;
      break;
    case "ch":
      size = parentSize * n * 0.6;
      break;
    default:
      return null;
  }
  return size > 0 ? size : null;
}

function applyFontShorthand(style: Computed, raw: string, parent: Computed) {
  for (const token of splitTokens(raw)) {
    const value = token.toLowerCase();
    if (value === "italic" || value === "oblique") style.italic = true;
    else if (value === "normal") {
      // `normal` only resets the parts the shorthand mentions; handled by
      // explicit longhands elsewhere, so leave the inherited style alone.
    } else if (value === "bold" || value === "bolder" || value === "lighter") {
      const weight = parseWeight(value, parent.weight);
      if (weight !== null) style.weight = weight;
    } else if (/^\d+(\.\d+)?$/.test(value)) {
      const weight = parseWeight(value, parent.weight);
      if (weight !== null && Number(value) >= 100) style.weight = weight;
    } else {
      const size = parseFontSize(value.split("/")[0], parent.fontSize);
      if (size !== null) style.fontSize = size;
    }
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

function parseBackground(value: string): string | null | undefined {
  const text = value.trim();
  const lower = text.toLowerCase();
  if (lower === "none" || lower === "transparent") return null;
  if (lower === "inherit") return undefined;
  if (lower === "currentcolor") return undefined;
  const tokens = splitTokens(text);
  for (const token of tokens) {
    const color = cleanColor(token, null);
    if (color !== undefined) return color;
  }
  const direct = cleanColor(text, null);
  if (direct !== undefined) return direct;
  return undefined;
}

function cleanColor(value: string, inherited: string | null): string | null | undefined {
  const text = value.trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();
  if (lower === "transparent") return null;
  if (lower === "currentcolor") return inherited;
  if (lower === "none") return null;
  if (
    /^#[0-9a-f]{3,8}$/i.test(text) ||
    /^[a-z]+$/i.test(text) ||
    /^(?:rgb|rgba|hsl|hsla)\([^)]*\)$/i.test(text)
  ) {
    return text;
  }
  return undefined;
}

function isNeutralColor(value: string | null): boolean {
  if (!value) return true;
  const color = value.trim().toLowerCase();
  if (
    color === "black" ||
    color === "white" ||
    color === "transparent" ||
    color === "none" ||
    color === "gray" ||
    color === "grey" ||
    color === "silver" ||
    color === "darkgray" ||
    color === "darkgrey" ||
    color === "dimgray" ||
    color === "dimgrey" ||
    color === "lightgray" ||
    color === "lightgrey" ||
    color === "gainsboro"
  ) {
    return true;
  }
  const hex = color.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const raw = hex[1];
    let r: number;
    let g: number;
    let b: number;
    if (raw.length === 3 || raw.length === 4) {
      r = parseInt(raw[0] + raw[0], 16);
      g = parseInt(raw[1] + raw[1], 16);
      b = parseInt(raw[2] + raw[2], 16);
    } else if (raw.length === 6 || raw.length === 8) {
      r = parseInt(raw.slice(0, 2), 16);
      g = parseInt(raw.slice(2, 4), 16);
      b = parseInt(raw.slice(4, 6), 16);
    } else {
      return false;
    }
    return r === g && g === b;
  }
  const rgb = color.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length >= 3) {
      const values = parts.slice(0, 3).map((part) =>
        part.endsWith("%") ? Number(part.slice(0, -1)) : Number(part),
      );
      if (values.every((n) => Number.isFinite(n))) {
        return values[0] === values[1] && values[1] === values[2];
      }
    }
  }
  return false;
}

function isSmall(style: Computed): boolean {
  return style.fontSize < style.parentFontSize * 0.92;
}

function serializeChildren(
  node: StyleNode,
  style: Computed,
  emitted: Emitted,
  computed: Map<StyleNode, Computed>,
  rules: CompiledRule[],
  baseColor: string | null,
  baseBackground: string | null,
): string {
  let out = "";
  for (const child of node.children) {
    if (child.type === "text") {
      out += serializeText(child.text ?? "", style, emitted, baseColor, baseBackground);
    } else {
      const childStyle = computed.get(child) ?? computeStyle(child, style, rules);
      out += serializeElement(
        child,
        childStyle,
        emitted,
        computed,
        rules,
        baseColor,
        baseBackground,
      );
    }
  }
  return out;
}

function serializeElement(
  node: StyleNode,
  style: Computed,
  emitted: Emitted,
  computed: Map<StyleNode, Computed>,
  rules: CompiledRule[],
  baseColor: string | null,
  baseBackground: string | null,
): string {
  if (SKIPPED_TAGS.has(node.tag) || node.tag === "#document") return "";
  if (style.hidden || style.display === "none") return "";

  const tag = node.tag;
  let outTag = tag;
  let supplied: Partial<Emitted> = {};

  switch (tag) {
    case "strong":
    case "b":
      outTag = style.weight >= 600 ? "strong" : "span";
      if (outTag === "strong") supplied = { bold: true };
      break;
    case "em":
    case "i":
    case "cite":
    case "var":
    case "dfn":
      outTag = style.italic ? "em" : "span";
      if (outTag === "em") supplied = { italic: true };
      break;
    case "u":
    case "ins":
      outTag = style.underline ? "u" : "span";
      if (outTag === "u") supplied = { underline: true };
      break;
    case "s":
    case "strike":
    case "del":
      outTag = style.strike ? "s" : "span";
      if (outTag === "s") supplied = { strike: true };
      break;
    case "sup":
      outTag = style.va === "super" ? "sup" : "span";
      if (outTag === "sup") supplied = { va: "super" };
      break;
    case "sub":
      outTag = style.va === "sub" ? "sub" : "span";
      if (outTag === "sub") supplied = { va: "sub" };
      break;
    case "small":
      outTag = isSmall(style) ? "small" : "span";
      if (outTag === "small") supplied = { small: true };
      break;
    case "mark":
      if (style.background) {
        outTag = "mark";
        supplied = { highlight: true };
      } else {
        outTag = "span";
      }
      break;
    case "code":
    case "tt":
    case "samp":
      outTag = "code";
      break;
    case "kbd":
      outTag = "kbd";
      break;
    case "a":
      outTag = "a";
      break;
    case "img":
      outTag = "img";
      break;
    case "br":
      outTag = "br";
      break;
    case "hr":
      outTag = "hr";
      break;
    case "p":
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
    case "blockquote":
    case "pre":
    case "ul":
    case "ol":
    case "li":
    case "table":
    case "thead":
    case "tbody":
    case "tfoot":
    case "tr":
    case "td":
    case "th":
    case "caption":
    case "details":
    case "summary":
      outTag = tag;
      break;
    default:
      if (tag === "big" || tag === "font" || tag === "span") {
        outTag = style.display === "block" || style.display === "list-item" ? "div" : "span";
      } else if (BLOCK_TAGS.has(tag)) {
        outTag = style.display === "inline" || style.display === "inline-block" ? "span" : "div";
      } else if (style.display === "block" || style.display === "list-item") {
        outTag = "div";
      } else {
        outTag = "span";
      }
      break;
  }

  // A display override on a paragraph/div-like node turns it inline; keep the
  // semantic tags (strong/em/a/img) and block structure otherwise.
  if (
    (outTag === "p" || outTag === "div") &&
    (style.display === "inline" || style.display === "inline-block")
  ) {
    outTag = "span";
  }

  if (outTag === "span" && node.children.length === 0) return "";
  if (VOID_TAGS.has(outTag)) {
    if (outTag === "img" && !node.attrs.src) return "";
    const attrs = serializeAttrs(node, outTag, style);
    return `<${outTag}${attrs}>`;
  }

  const nextEmitted: Emitted = { ...emitted, ...supplied };
  const inner = serializeChildren(
    node,
    style,
    nextEmitted,
    computed,
    rules,
    baseColor,
    baseBackground,
  );
  if (!inner) return "";

  const attrs = serializeAttrs(node, outTag, style);
  if (outTag === "span" && !attrs) return inner;
  return `<${outTag}${attrs}>${inner}</${outTag}>`;
}

function serializeAttrs(node: StyleNode, outTag: string, style: Computed): string {
  const attrs: string[] = [];
  const add = (name: string, value: string | undefined) => {
    if (value === undefined || value === "") return;
    attrs.push(`${name}="${escapeAttr(value)}"`);
  };
  const source = node.attrs;
  switch (outTag) {
    case "a":
      add("href", source.href);
      add("title", source.title);
      break;
    case "img":
      add("src", source.src);
      add("alt", source.alt);
      add("title", source.title);
      add("width", source.width);
      add("height", source.height);
      break;
    case "ol":
      add("start", source.start);
      break;
    case "details":
      if ("open" in source) attrs.push("open");
      break;
    case "td":
    case "th":
      add("colspan", source.colspan);
      add("rowspan", source.rowspan);
      break;
    case "mark": {
      if (style.background && style.background.toLowerCase() !== "#fde68a") {
        add("style", `background-color:${style.background}`);
      }
      break;
    }
    default:
      break;
  }
  if (
    outTag === "p" ||
    outTag === "div" ||
    outTag === "h1" ||
    outTag === "h2" ||
    outTag === "h3" ||
    outTag === "h4" ||
    outTag === "h5" ||
    outTag === "h6"
  ) {
    if (style.align === "center" || style.align === "right" || style.align === "left") {
      add("align", style.align);
    }
  }
  if (source.id) add("id", source.id);
  return attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
}

function serializeText(
  text: string,
  style: Computed,
  emitted: Emitted,
  baseColor: string | null,
  baseBackground: string | null,
): string {
  if (!text) return "";
  let out = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  if (
    style.color &&
    !isNeutralColor(style.color) &&
    (!baseColor || style.color.toLowerCase() !== baseColor.toLowerCase())
  ) {
    out = `<span style="color:${escapeAttr(style.color)}">${out}</span>`;
  }
  if (
    style.background &&
    !isNeutralColor(style.background) &&
    (!baseBackground || style.background.toLowerCase() !== baseBackground.toLowerCase()) &&
    !emitted.highlight
  ) {
    out = `<mark style="background-color:${escapeAttr(style.background)}">${out}</mark>`;
  }
  if (isSmall(style) && !emitted.small) out = `<small>${out}</small>`;
  if (style.va && emitted.va !== style.va) {
    out = style.va === "super" ? `<sup>${out}</sup>` : `<sub>${out}</sub>`;
  }
  if (style.underline && !emitted.underline) out = `<u>${out}</u>`;
  if (style.strike && !emitted.strike) out = `<s>${out}</s>`;
  if (style.italic && !emitted.italic) out = `<em>${out}</em>`;
  if (style.weight >= 600 && !emitted.bold) out = `<strong>${out}</strong>`;
  return out;
}
