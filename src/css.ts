// A small CSS subset for EPUB chapters: stylesheet parsing, selector matching
// and the cascade. The reader does not have a browser layout engine, so only
// properties that map to TextView's semantic markup or its few inline styles
// are kept; layout properties stay with the reader's own settings.

export interface CssDeclaration {
  name: string;
  value: string;
  important: boolean;
}

export interface CssRule {
  /** One selector per comma-separated item. */
  selectors: string[];
  declarations: CssDeclaration[];
  /** Source order across all sheets of a chapter. */
  order: number;
}

export interface ParsedStyleSheet {
  /** Top-level screen `@import` targets, in source order. */
  imports: string[];
  rules: CssRule[];
}

export interface StyleNode {
  type: "element" | "text";
  tag: string;
  attrs: Record<string, string>;
  text?: string;
  children: StyleNode[];
  parent: StyleNode | null;
}

interface AttrTest {
  name: string;
  op: "exists" | "=" | "~=" | "|=" | "^=" | "$=" | "*=";
  value: string;
  insensitive: boolean;
}

interface Compound {
  tag: string | null;
  id: string | null;
  classes: string[];
  attrs: AttrTest[];
  pseudos: Array<
    | "first-child"
    | "last-child"
    | "root"
    | "link"
    | "any-link"
    | "empty"
    | { not: ParsedSelector }
  >;
}

export interface ParsedSelector {
  compounds: Compound[];
  /** combinators[i] connects compounds[i] and compounds[i + 1]. */
  combinators: Array<" " | ">" | "+" | "~">;
  specificity: number;
}

const MAX_CSS_BYTES = 16 * 1024 * 1024;
const MAX_RULES = 16_384;
const MAX_RULE_DEPTH = 16;
const MAX_DECLS = 4_096;

/** Parses a stylesheet, flattening screen `@media` / `@supports` blocks. */
export function parseStyleSheet(css: string): ParsedStyleSheet {
  const sheet: ParsedStyleSheet = { imports: [], rules: [] };
  parseLevel(truncate(css, MAX_CSS_BYTES), sheet, 0);
  sheet.rules.forEach((rule, index) => {
    rule.order = index;
  });
  return sheet;
}

/**
 * Parses only the stylesheet's top-level `@import` targets. Used by the
 * EPUB loader to fetch imported files before the sheet that imports them.
 */
export function cssImports(css: string): string[] {
  return parseStyleSheet(css).imports;
}

function truncate(css: string, max: number): string {
  if (css.length <= max) return css;
  let end = max;
  const code = css.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return css.slice(0, end);
}

function parseLevel(css: string, sheet: ParsedStyleSheet, depth: number) {
  if (depth > MAX_RULE_DEPTH || sheet.rules.length >= MAX_RULES) return;
  let i = 0;
  while (i < css.length) {
    i = skipSpaceAndComments(css, i);
    while (i < css.length && css[i] === ";") i = skipSpaceAndComments(css, i + 1);
    if (i >= css.length) break;
    if (css[i] === "@") {
      const start = i;
      i += 1;
      while (i < css.length && /[A-Za-z0-9_-]/.test(css[i])) i += 1;
      const name = css.slice(start + 1, i).toLowerCase();
      const preludeStart = i;
      while (i < css.length && css[i] !== "{" && css[i] !== ";") i += 1;
      const prelude = css.slice(preludeStart, i);
      if (i >= css.length) break;
      if (css[i] === ";") {
        if (name === "import" && depth === 0) {
          const imported = parseImport(prelude);
          if (imported && mediaMatches(imported.media)) sheet.imports.push(imported.href);
        }
        i += 1;
        continue;
      }
      const end = matchBrace(css, i);
      const body = css.slice(i + 1, end);
      if (name === "media") {
        if (mediaMatches(prelude)) parseLevel(body, sheet, depth + 1);
      } else if (
        name === "supports" ||
        name === "document" ||
        name === "layer" ||
        name === "container"
      ) {
        parseLevel(body, sheet, depth + 1);
      }
      i = end + 1;
      continue;
    }

    const selectorStart = i;
    while (i < css.length && css[i] !== "{") {
      if (css[i] === '"' || css[i] === "'") {
        i = skipString(css, i);
      } else if (css[i] === "/" && css[i + 1] === "*") {
        i = skipComment(css, i);
      } else {
        i += 1;
      }
    }
    if (i >= css.length) break;
    const selectorText = css.slice(selectorStart, i).trim();
    const end = matchBrace(css, i);
    const body = css.slice(i + 1, end);
    i = end + 1;
    if (!selectorText || sheet.rules.length >= MAX_RULES) continue;
    const declarations = parseDeclarations(body);
    if (declarations.length === 0) continue;
    const selectors = splitTopLevel(selectorText, ",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (selectors.length > 0) {
      sheet.rules.push({ selectors, declarations, order: sheet.rules.length });
    }
  }
}

function skipComment(css: string, i: number): number {
  const end = css.indexOf("*/", i + 2);
  return end < 0 ? css.length : end + 2;
}

function skipString(css: string, i: number): number {
  const quote = css[i];
  i += 1;
  while (i < css.length) {
    if (css[i] === "\\") {
      i += 2;
      continue;
    }
    if (css[i] === quote) return i + 1;
    i += 1;
  }
  return i;
}

function skipSpaceAndComments(css: string, i: number): number {
  while (i < css.length) {
    const ch = css[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
      i += 1;
    } else if (ch === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
    } else {
      break;
    }
  }
  return i;
}

function matchBrace(css: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < css.length) {
    if (css[i] === '"' || css[i] === "'") {
      i = skipString(css, i);
      continue;
    }
    if (css[i] === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return css.length;
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let bracket = 0;
  let paren = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i = skipString(text, i);
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i = skipComment(text, i);
      continue;
    }
    if (ch === "[") bracket += 1;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === separator && bracket === 0 && paren === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/** Declarations of a rule body or an inline `style` attribute. */
export function parseDeclarations(body: string, limit = MAX_DECLS): CssDeclaration[] {
  const out: CssDeclaration[] = [];
  for (const part of splitDeclarations(body)) {
    if (out.length >= limit) break;
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    let value = part.slice(colon + 1).trim();
    if (!name || !value) continue;
    let important = false;
    const bang = value.match(/!\s*important\s*$/i);
    if (bang) {
      important = true;
      value = value.slice(0, bang.index).trim();
    }
    if (value) out.push({ name, value, important });
  }
  return out;
}

function splitDeclarations(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      i = skipString(body, i);
      continue;
    }
    if (ch === "/" && body[i + 1] === "*") {
      i = skipComment(body, i);
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === ";" && paren === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(body.slice(start));
  return parts;
}

function parseImport(prelude: string): { href: string; media: string } | null {
  const text = prelude.trim();
  if (!text) return null;
  let href = "";
  let rest = "";
  if (/^url\(/i.test(text)) {
    const close = text.indexOf(")");
    if (close < 0) return null;
    href = unquote(text.slice(4, close));
    rest = text.slice(close + 1);
  } else if (text[0] === '"' || text[0] === "'") {
    const quote = text[0];
    let end = 1;
    while (end < text.length && text[end] !== quote) {
      if (text[end] === "\\") end += 2;
      else end += 1;
    }
    if (end >= text.length) return null;
    href = text.slice(1, end);
    rest = text.slice(end + 1);
  } else {
    const match = text.match(/^([^\s;]+)([\s\S]*)$/);
    if (!match) return null;
    href = match[1];
    rest = match[2];
  }
  href = href.trim();
  return href ? { href, media: rest.trim() } : null;
}

function unquote(text: string): string {
  const trimmed = text.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') ||
      (trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** True when a media query / `media` attribute applies to the reader. */
export function mediaMatches(media: string | undefined | null): boolean {
  const text = (media ?? "").trim().toLowerCase();
  if (!text) return true;
  const onlyPrint = /\bprint\b/.test(text) && !/\b(screen|all)\b/.test(text);
  const onlySpeech = /\bspeech\b/.test(text) && !/\b(screen|all|print)\b/.test(text);
  return !onlyPrint && !onlySpeech;
}

export function parseSelectorList(selectors: readonly string[]): ParsedSelector[] {
  const out: ParsedSelector[] = [];
  for (const selector of selectors) {
    const parsed = parseSelector(selector);
    if (parsed) out.push(parsed);
  }
  return out;
}

function parseSelector(text: string): ParsedSelector | null {
  const input = text.trim();
  if (!input || input.length > 4096) return null;
  let i = 0;
  const compounds: Compound[] = [];
  const combinators: Array<" " | ">" | "+" | "~"> = [];

  while (i < input.length) {
    i = skipSelectorSpace(input, i);
    if (i >= input.length) break;
    if (compounds.length > 0) {
      const ch = input[i];
      if (ch === ">" || ch === "+" || ch === "~") {
        combinators.push(ch);
        i = skipSelectorSpace(input, i + 1);
      } else {
        combinators.push(" ");
      }
    }
    const compound = parseCompound(input, i);
    if (!compound || compound.next <= i) return null;
    compounds.push(compound.node);
    i = compound.next;
    if (i < input.length && !/[\s>+~]/.test(input[i])) return null;
  }
  if (compounds.length === 0 || compounds.length > 32) return null;

  let specificity = 0;
  for (const compound of compounds) {
    if (compound.id) specificity += 100;
    specificity += compound.classes.length * 10;
    specificity += compound.attrs.length * 10;
    for (const pseudo of compound.pseudos) {
      if (typeof pseudo === "string") {
        specificity += pseudo === "root" ? 10 : 10;
      } else {
        specificity += pseudo.not.specificity;
      }
    }
    if (compound.tag) specificity += 1;
  }
  return { compounds, combinators, specificity };
}

function skipSelectorSpace(text: string, i: number): number {
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

function readIdent(text: string, i: number): { value: string; next: number } | null {
  const start = i;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (/[A-Za-z0-9_-]/.test(ch) || ch.charCodeAt(0) >= 0x80) i += 1;
    else break;
  }
  if (i === start) return null;
  return { value: text.slice(start, i), next: i };
}

function parseCompound(
  text: string,
  start: number,
): { node: Compound; next: number } | null {
  let i = start;
  const compound: Compound = {
    tag: null,
    id: null,
    classes: [],
    attrs: [],
    pseudos: [],
  };
  if (text[i] === "*") {
    i += 1;
  } else if (/[A-Za-z_\\]/.test(text[i]) || text.charCodeAt(i) >= 0x80) {
    const ident = readIdent(text, i);
    if (!ident) return null;
    compound.tag = ident.value.toLowerCase();
    i = ident.next;
  }
  let consumedAny = compound.tag !== null || text[start] === "*";
  while (i < text.length) {
    const ch = text[i];
    if (ch === ".") {
      const ident = readIdent(text, i + 1);
      if (!ident) return null;
      compound.classes.push(ident.value);
      i = ident.next;
      consumedAny = true;
    } else if (ch === "#") {
      const ident = readIdent(text, i + 1);
      if (!ident) return null;
      compound.id = ident.value;
      i = ident.next;
      consumedAny = true;
    } else if (ch === "[") {
      const attr = parseAttrSelector(text, i + 1);
      if (!attr) return null;
      compound.attrs.push(attr.node);
      i = attr.next;
      consumedAny = true;
    } else if (ch === ":") {
      if (text[i + 1] === ":") return null;
      const ident = readIdent(text, i + 1);
      if (!ident) return null;
      const name = ident.value.toLowerCase();
      i = ident.next;
      if (name === "not") {
        if (text[i] !== "(") return null;
        const close = findClosingParen(text, i);
        if (close < 0) return null;
        const inner = parseSelector(text.slice(i + 1, close));
        if (!inner) return null;
        compound.pseudos.push({ not: inner });
        i = close + 1;
      } else if (
        name === "first-child" ||
        name === "last-child" ||
        name === "root" ||
        name === "link" ||
        name === "any-link" ||
        name === "empty"
      ) {
        compound.pseudos.push(name);
      } else {
        return null;
      }
      consumedAny = true;
    } else {
      break;
    }
  }
  if (!consumedAny) return null;
  return { node: compound, next: i };
}

function findClosingParen(text: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < text.length) {
    if (text[i] === '"' || text[i] === "'") {
      i = skipString(text, i);
      continue;
    }
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function parseAttrSelector(
  text: string,
  start: number,
): { node: AttrTest; next: number } | null {
  let i = skipSelectorSpace(text, start);
  const name = readIdent(text, i);
  if (!name) return null;
  i = skipSelectorSpace(text, name.next);
  let op: AttrTest["op"] = "exists";
  let value = "";
  if (text[i] !== "]") {
    const two = text.slice(i, i + 2);
    if (two === "~=" || two === "|=" || two === "^=" || two === "$=" || two === "*=") {
      op = two as AttrTest["op"];
      i += 2;
    } else if (text[i] === "=") {
      op = "=";
      i += 1;
    } else {
      return null;
    }
    i = skipSelectorSpace(text, i);
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i];
      const end = skipString(text, i);
      value = text.slice(i + 1, end - 1);
      i = end;
    } else {
      const ident = readIdent(text, i);
      if (!ident) return null;
      value = ident.value;
      i = ident.next;
    }
    i = skipSelectorSpace(text, i);
  }
  if (text[i] !== "]") return null;
  i += 1;
  let insensitive = false;
  // Optional case-insensitivity flag is consumed if present before `]` in
  // source; not needed for the subset's selectors.
  return {
    node: {
      name: name.value.toLowerCase(),
      op,
      value: value.replace(/\\(.)/g, "$1"),
      insensitive,
    },
    next: i,
  };
}

/** Matches `selector` against `node`; returns its specificity or null. */
export function matchSelector(
  node: StyleNode,
  selector: ParsedSelector,
): number | null {
  if (node.type !== "element") return null;
  return matchAt(node, selector, selector.compounds.length - 1)
    ? selector.specificity
    : null;
}

function matchAt(node: StyleNode, selector: ParsedSelector, index: number): boolean {
  if (!matchesCompound(node, selector.compounds[index])) return false;
  if (index === 0) return true;
  const combinator = selector.combinators[index - 1];
  if (combinator === ">") {
    const parent = node.parent;
    return !!parent && parent.type === "element" && matchAt(parent, selector, index - 1);
  }
  if (combinator === " ") {
    let parent = node.parent;
    while (parent && parent.type === "element") {
      if (matchAt(parent, selector, index - 1)) return true;
      parent = parent.parent;
    }
    return false;
  }
  if (combinator === "+") {
    const prev = siblingElement(node, -1);
    return !!prev && matchAt(prev, selector, index - 1);
  }
  let prev = siblingElement(node, -1);
  while (prev) {
    if (matchAt(prev, selector, index - 1)) return true;
    prev = siblingElement(prev, -1);
  }
  return false;
}

function siblingElement(node: StyleNode, direction: -1 | 1): StyleNode | null {
  const parent = node.parent;
  if (!parent) return null;
  const index = parent.children.indexOf(node);
  if (index < 0) return null;
  for (let i = index + direction; i >= 0 && i < parent.children.length; i += direction) {
    const sibling = parent.children[i];
    if (sibling.type === "element") return sibling;
  }
  return null;
}

function matchesCompound(node: StyleNode, compound: Compound): boolean {
  if (node.type !== "element") return false;
  if (compound.tag && node.tag !== compound.tag) return false;
  if (compound.id !== null && node.attrs.id !== compound.id) return false;
  if (compound.classes.length > 0) {
    const classes = (node.attrs.class ?? "").split(/\s+/);
    for (const name of compound.classes) {
      if (!classes.includes(name)) return false;
    }
  }
  for (const attr of compound.attrs) {
    if (!matchesAttr(node, attr)) return false;
  }
  for (const pseudo of compound.pseudos) {
    if (typeof pseudo === "string") {
      if (!matchesPseudo(node, pseudo)) return false;
    } else if (matchSelector(node, pseudo.not) !== null) {
      return false;
    }
  }
  return true;
}

function matchesAttr(node: StyleNode, test: AttrTest): boolean {
  const actual = node.attrs[test.name];
  if (actual === undefined) return false;
  if (test.op === "exists") return true;
  const left = test.insensitive ? actual.toLowerCase() : actual;
  const right = test.insensitive ? test.value.toLowerCase() : test.value;
  switch (test.op) {
    case "=":
      return left === right;
    case "~=":
      return left.split(/\s+/).includes(right);
    case "|=":
      return left === right || left.startsWith(`${right}-`);
    case "^=":
      return right.length > 0 && left.startsWith(right);
    case "$=":
      return right.length > 0 && left.endsWith(right);
    case "*=":
      return right.length > 0 && left.includes(right);
  }
}

function matchesPseudo(
  node: StyleNode,
  pseudo: "first-child" | "last-child" | "root" | "link" | "any-link" | "empty",
): boolean {
  switch (pseudo) {
    case "first-child":
      return siblingElement(node, -1) === null;
    case "last-child":
      return siblingElement(node, 1) === null;
    case "root":
      return !node.parent || node.parent.type !== "element";
    case "link":
    case "any-link":
      return node.tag === "a" && !!node.attrs.href;
    case "empty":
      return node.children.every(
        (child) =>
          child.type === "element" ||
          (child.type === "text" && (child.text ?? "").trim().length === 0),
      );
  }
}
