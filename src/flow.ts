// Flattens a parsed chapter document into flow blocks that our own paginator
// can reason about, and turns measured line boundaries back into slices of
// rich inline content for rendering.

import type { TextStyle } from "nsh";
import type {
  TextViewBlock,
  TextViewDocument,
  TextViewInline,
} from "nsh/base";
import { lineHeightOf } from "./reading";
import type { ReaderSettings } from "./types";

export type FlowRole =
  | "paragraph"
  | "heading"
  | "quote"
  | "listItem"
  | "code"
  | "footnote"
  | "atomic";

export interface FlowBlock {
  id: string;
  role: FlowRole;
  /** Inline content for a text block; empty for an atomic block. */
  content: TextViewInline[];
  /** Plain UTF-16 text of `content`, in the same order and lengths. */
  plain: string;
  /** Style of the block's Text, without width/indent/color (theme independent). */
  style: TextStyle;
  /** Body line height of this block, used by the paginator. */
  lineHeight: number;
  /** Left inset of the content inside the text column. */
  indent: number;
  /** First-line indent, in points. */
  firstIndent: number;
  /** List marker, shown only on the first fragment of the block. */
  marker?: string;
  markerWidth?: number;
  marginBefore: number;
  marginAfter: number;
  keepWithNext: boolean;
  flushable: boolean;
  quote: boolean;
  /** The original block when this flow block is laid out by native TextView. */
  atomic?: TextViewBlock;
}

export interface LineRange {
  start: number;
  end: number;
}

export interface MeasuredText {
  kind: "text";
  lines: string[];
  ranges: LineRange[] | null;
}

export interface MeasuredAtomic {
  kind: "atomic";
  height: number;
}

export type MeasuredBlock = MeasuredText | MeasuredAtomic;

export interface FlattenContext {
  indent: number;
  quote: boolean;
  footnote: boolean;
  listDepth: number;
}

export function plainOf(nodes: readonly TextViewInline[]): string {
  let text = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "keyboard":
        text += node.text;
        break;
      case "code":
        text += node.code;
        break;
      case "math":
        text += node.tex;
        break;
      case "image":
        text += node.alt ?? "";
        break;
      case "break":
        text += "\n";
        break;
      case "footnoteReference":
        text += `[${node.index}]`;
        break;
      case "custom":
        text += node.content ? plainOf(node.content) : (node.text ?? "");
        break;
      default:
        if ("content" in node && node.content) text += plainOf(node.content);
        break;
    }
  }
  return text;
}

/** Plain text of a block, including tables, code and custom containers. */
export function plainOfBlock(block: TextViewBlock): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return plainOf(block.content);
    case "blockquote":
      return block.children.map(plainOfBlock).join("\n");
    case "list":
      return block.items
        .map((item) => item.children.map(plainOfBlock).join("\n"))
        .join("\n");
    case "codeBlock":
      return block.content ? plainOf(block.content) : block.code;
    case "math":
      return block.tex;
    case "table": {
      const rows = [
        block.head,
        ...(block.rows ?? []),
      ];
      return rows
        .map((row) => row.map((cell) => plainOf(cell.content)).join("\t"))
        .join("\n");
    }
    case "rule":
      return "";
    case "details":
      return [plainOf(block.summary), ...block.children.map(plainOfBlock)]
        .filter((text) => text.length > 0)
        .join("\n");
    case "custom":
      if (block.content) return plainOf(block.content);
      if (block.children) return block.children.map(plainOfBlock).join("\n");
      return block.text ?? "";
    default:
      return "";
  }
}

/** True when inline content only contains styles our native `<Text>` renderer supports. */
export function isSupportedInline(nodes: readonly TextViewInline[]): boolean {
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "code":
      case "keyboard":
      case "strong":
      case "emphasis":
      case "strikethrough":
      case "underline":
      case "superscript":
      case "subscript":
      case "small":
      case "highlight":
      case "textStyle":
      case "link":
        if ("content" in node && node.content && !isSupportedInline(node.content)) return false;
        break;
      default:
        // Images, formulas, breaks, footnote references and custom nodes keep
        // their native TextView rendering as atomic blocks.
        return false;
    }
  }
  return true;
}

/** Slices inline content by UTF-16 offsets, preserving every wrapper style. */
function inlineNodeLength(node: TextViewInline): number {
  switch (node.type) {
    case "text":
    case "keyboard":
      return node.text.length;
    case "code":
      return node.code.length;
    case "math":
      return node.tex.length;
    case "image":
    case "break":
    case "footnoteReference":
      return 1;
    case "custom":
      return node.content ? plainOf(node.content).length : (node.text?.length ?? 1);
    default:
      return "content" in node && node.content ? plainOf(node.content).length : 0;
  }
}

/** Slices inline content by UTF-16 offsets, preserving every wrapper style. */
export function sliceInline(
  nodes: readonly TextViewInline[],
  start: number,
  end: number,
): TextViewInline[] {
  const out: TextViewInline[] = [];
  const from = Math.max(0, start);
  const to = Math.max(from, end);
  let cursor = 0;

  function visit(list: readonly TextViewInline[]) {
    for (const node of list) {
      const length = inlineNodeLength(node);
      const nodeStart = cursor;
      const nodeEnd = nodeStart + length;
      cursor = nodeEnd;
      if (nodeEnd <= from) continue;
      if (nodeStart >= to) break;
      const localStart = Math.max(0, from - nodeStart);
      const localEnd = Math.min(length, to - nodeStart);
      switch (node.type) {
        case "text": {
          if (localEnd > localStart) {
            out.push({ ...node, text: node.text.slice(localStart, localEnd) });
          }
          break;
        }
        case "code": {
          if (localEnd > localStart) {
            out.push({ ...node, code: node.code.slice(localStart, localEnd) });
          }
          break;
        }
        case "keyboard": {
          if (localEnd > localStart) {
            out.push({ ...node, text: node.text.slice(localStart, localEnd) });
          }
          break;
        }
        case "math":
        case "image":
        case "break":
        case "footnoteReference":
        case "custom":
          out.push(node);
          break;
        default: {
          if ("content" in node && node.content) {
            const nested = sliceInline(node.content, localStart, localEnd);
            if (nested.length > 0) {
              out.push({ ...node, content: nested } as TextViewInline);
            }
          }
          break;
        }
      }
    }
  }

  visit(nodes);
  return out;
}

/**
 * Maps each laid-out line's text back to its UTF-16 range in the source
 * plain text. Native layout can trim spaces at line breaks; those gaps are
 * skipped. Returns null for text whose mapping is ambiguous (callers can
 * still render the line strings as plain text).
 */
export function lineRanges(plain: string, lineTexts: readonly string[]): LineRange[] | null {
  const ranges: LineRange[] = [];
  let cursor = 0;
  for (const text of lineTexts) {
    let start = cursor;
    if (text.length > 0 && !/^\s/.test(text)) {
      while (start < plain.length && /\s/.test(plain[start])) start += 1;
    }
    let end: number;
    if (plain.startsWith(text, start)) {
      end = start + text.length;
    } else {
      const found = plain.indexOf(text, cursor);
      if (found < 0 || plain.slice(cursor, found).trim() !== "") return null;
      start = found;
      end = found + text.length;
    }
    ranges.push({ start, end });
    cursor = end;
  }
  if (plain.slice(cursor).trim() !== "") return null;
  return ranges;
}

export function fragmentContent(
  block: FlowBlock,
  measured: MeasuredBlock,
  startLine: number,
  endLine: number,
): TextViewInline[] {
  if (measured.kind !== "text") return [];
  if (measured.ranges) {
    const first = measured.ranges[startLine];
    const last = measured.ranges[endLine - 1];
    if (first && last) {
      return sliceInline(block.content, first.start, last.end);
    }
  }
  const text = measured.lines.slice(startLine, endLine).join("");
  return text ? [{ type: "text", text }] : [];
}

export function flattenDocument(
  document: TextViewDocument,
  settings: ReaderSettings,
  totalWidth: number,
): FlowBlock[] {
  const line = lineHeightOf(settings);
  const fontSize = settings.fontSize;
  const paragraphSpacing = Math.round(line * settings.paragraphSpacing);
  const quoteIndent = Math.round(fontSize * 1.15);
  const listStep = Math.round(fontSize * 1.8);
  const listMarkerWidth = Math.round(fontSize * 1.6);
  const out: FlowBlock[] = [];
  let idCounter = 0;

  function nextId(): string {
    idCounter += 1;
    return `b${idCounter}`;
  }

  function textWidth(indent: number): number {
    return Math.max(40, totalWidth - indent);
  }

  function atomic(block: TextViewBlock, ctx: FlattenContext, keepWithNext = false): FlowBlock {
    return {
      id: nextId(),
      role: "atomic",
      content: [],
      plain: plainOfBlock(block),
      style: { fontSize, lineHeight: line },
      lineHeight: line,
      indent: ctx.indent,
      firstIndent: 0,
      marginBefore: 0,
      marginAfter: 0,
      keepWithNext,
      flushable: false,
      quote: ctx.quote,
      atomic: block,
    };
  }

  function paragraphBlock(
    block: Extract<TextViewBlock, { type: "paragraph" }>,
    ctx: FlattenContext,
  ): FlowBlock | null {
    if (plainOf(block.content).trim().length === 0) return null;
    if (!isSupportedInline(block.content)) return atomic(block, ctx);
    const base = Math.max(11, fontSize - (ctx.footnote ? 2 : 0));
    const align = block.align;
    const role: FlowRole = ctx.footnote ? "footnote" : ctx.quote ? "quote" : "paragraph";
    return {
      id: nextId(),
      role,
      content: block.content,
      plain: plainOf(block.content),
      style: {
        fontSize: base,
        lineHeight: line,
        textAlign: align ?? "justify",
      },
      lineHeight: line,
      indent: ctx.indent,
      firstIndent: ctx.footnote || align ? 0 : Math.round(base * 2),
      marginBefore: 0,
      marginAfter: ctx.footnote ? Math.round(line * 0.25) : paragraphSpacing,
      keepWithNext: false,
      flushable: !ctx.footnote,
      quote: ctx.quote,
    };
  }

  function headingBlock(
    block: Extract<TextViewBlock, { type: "heading" }>,
    ctx: FlattenContext,
  ): FlowBlock | null {
    if (plainOf(block.content).trim().length === 0) return null;
    if (!isSupportedInline(block.content)) return atomic(block, ctx, true);
    return {
      id: nextId(),
      role: "heading",
      content: block.content,
      plain: plainOf(block.content),
      style: {
        fontSize: fontSize + 2,
        lineHeight: line,
        fontWeight: "bold",
        textAlign: block.align ?? "left",
      },
      lineHeight: line,
      indent: ctx.indent,
      firstIndent: 0,
      marginBefore: 0,
      marginAfter: line,
      keepWithNext: true,
      flushable: false,
      quote: ctx.quote,
    };
  }

  function walkBlocks(blocks: readonly TextViewBlock[], ctx: FlattenContext) {
    for (const block of blocks) {
      switch (block.type) {
        case "paragraph": {
          const flow = paragraphBlock(block, ctx);
          if (flow) out.push(flow);
          break;
        }
        case "heading": {
          const flow = headingBlock(block, ctx);
          if (flow) out.push(flow);
          break;
        }
        case "blockquote": {
          const before = out.length;
          const childCtx: FlattenContext = {
            ...ctx,
            indent: ctx.indent + quoteIndent,
            quote: true,
          };
          walkBlocks(block.children, childCtx);
          if (out.length > before) {
            out[before].marginBefore += line;
            out[out.length - 1].marginAfter += line;
          }
          break;
        }
        case "list": {
          const start = block.start ?? 1;
          block.items.forEach((item, itemIndex) => {
            const itemIndent = ctx.indent + listStep;
            let marker: string;
            if (item.checked !== undefined) marker = item.checked ? "☑" : "☐";
            else if (block.ordered) marker = `${start + itemIndex}.`;
            else marker = ["•", "◦", "▪"][ctx.listDepth % 3];
            const before = out.length;
            const childCtx: FlattenContext = {
              ...ctx,
              indent: itemIndent,
              listDepth: ctx.listDepth + 1,
            };
            walkBlocks(item.children, childCtx);
            if (out.length > before) {
              const first = out[before];
              first.marker = marker;
              first.markerWidth = listMarkerWidth;
              if (block.loose && itemIndex + 1 < block.items.length) {
                out[out.length - 1].marginAfter += Math.round(fontSize * 0.25);
              }
            }
          });
          break;
        }
        case "codeBlock": {
          const code = block.code.replace(/\r\n?/g, "\n");
          if (code.trim().length === 0) break;
          let content: TextViewInline[];
          if (block.content && block.content.length > 0) {
            content = block.content;
          } else {
            const preserved = code.replace(/\t/g, "    ").replace(/ /g, "\u00a0");
            content = [{ type: "text", text: preserved }];
          }
          out.push({
            id: nextId(),
            role: "code",
            content,
            plain: plainOf(content),
            style: {
              fontSize: Math.max(11, fontSize - 2),
              lineHeight: line,
              fontFamily: "monospace",
              textAlign: "left",
            },
            lineHeight: line,
            indent: ctx.indent,
            firstIndent: 0,
            marginBefore: Math.round(line * 0.25),
            marginAfter: Math.round(line * 0.25),
            keepWithNext: false,
            flushable: false,
            quote: ctx.quote,
          });
          break;
        }
        default: {
          // Tables, formulas, rules, details and custom containers keep their
          // native TextView rendering, measured as atomic blocks.
          out.push(atomic(block, ctx));
          break;
        }
      }
    }
  }

  walkBlocks(document.blocks, {
    indent: 0,
    quote: false,
    footnote: false,
    listDepth: 0,
  });

  if (document.footnotes && document.footnotes.length > 0) {
    for (const note of document.footnotes) {
      const before = out.length;
      walkBlocks(note.children, {
        indent: 0,
        quote: false,
        footnote: true,
        listDepth: 0,
      });
      if (out.length > before) {
        out[before].marginBefore += line;
        const first = out[before];
        if (first.role !== "atomic") {
          const prefix = `[${note.index}] `;
          first.content = [{ type: "text", text: prefix }, ...first.content];
          first.plain = prefix + first.plain;
          first.firstIndent = 0;
        }
      }
    }
  }

  // Make sure every block has a usable text width even for deeply nested
  // content; the renderer uses the same formula.
  for (const block of out) {
    if (block.indent > totalWidth - 40) block.indent = Math.max(0, totalWidth - 40);
    void textWidth(block.indent);
  }

  return out;
}
