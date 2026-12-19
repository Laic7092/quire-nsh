// Parses a chapter's XHTML/HTML into the small DOM shared by the CSS and
// flow layout engines, and collects the chapter's stylesheet sources.

import { mediaMatches, type StyleNode } from "./css";
import { decodeEntities } from "./text";

export type StyleSource =
  | { kind: "inline"; text: string; media?: string }
  | { kind: "link"; href: string; media?: string };

export interface ParsedChapter {
  root: StyleNode;
  /** Stylesheet sources in document order (linked and inline). */
  sources: StyleSource[];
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

