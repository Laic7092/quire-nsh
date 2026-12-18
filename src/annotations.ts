// Bookmarks, highlights and notes of one book, kept on this device, and the
// tiny document pass that wraps highlighted text in `<mark>` nodes.

import { Storage } from "nsh";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { plainOf, sliceInline } from "./flow";

export type AnnotationKind = "bookmark" | "highlight" | "note";

export interface BookAnnotation {
  id: string;
  kind: AnnotationKind;
  chapter: number;
  /** Where in the chapter the bookmark or highlight lives, 0 to 1. */
  fraction: number;
  /** Start of the selected text in the chapter's plain text, when known. */
  start?: number | null;
  /** The selected text (empty for a bookmark). */
  text: string;
  /** The note's own text (for a note). */
  note?: string;
  createdAt: number;
}

export interface SelectionInfo {
  chapter: number;
  text: string;
  start: number | null;
}

const PREFIX = "quire.annotations.";

export function annotationKey(bookId: string): string {
  return PREFIX + bookId;
}

function isAnnotation(value: unknown): value is BookAnnotation {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<BookAnnotation>;
  return (
    typeof item.id === "string" &&
    (item.kind === "bookmark" || item.kind === "highlight" || item.kind === "note") &&
    typeof item.chapter === "number" &&
    typeof item.text === "string"
  );
}

export async function loadAnnotations(bookId: string): Promise<BookAnnotation[]> {
  const raw = await Storage.getItem(annotationKey(bookId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isAnnotation).map((item) => ({
      ...item,
      chapter: Math.max(0, Math.floor(item.chapter)),
      fraction: Math.min(1, Math.max(0, item.fraction ?? 0)),
      note: typeof item.note === "string" ? item.note : undefined,
      createdAt: item.createdAt ?? 0,
    }));
  } catch {
    return [];
  }
}

export async function saveAnnotations(
  bookId: string,
  annotations: BookAnnotation[],
): Promise<void> {
  await Storage.setItem(annotationKey(bookId), JSON.stringify(annotations));
}

export function newAnnotationId(): string {
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function annotationSignature(
  annotations: readonly BookAnnotation[],
  chapter: number,
): string {
  return annotations
    .filter(
      (item) =>
        item.chapter === chapter &&
        (item.kind === "highlight" || item.kind === "note") &&
        item.text.trim().length > 0,
    )
    .map((item) => `${item.id}:${item.text}`)
    .join("|");
}

function decorateInline(
  nodes: readonly TextViewInline[],
  highlights: readonly BookAnnotation[],
): TextViewInline[] {
  if (highlights.length === 0 || nodes.length === 0) return [...nodes];
  const plain = plainOf(nodes);
  if (plain.length === 0) return [...nodes];
  const ranges: { start: number; end: number }[] = [];
  for (const item of highlights) {
    const text = item.text.trim();
    if (text.length === 0) continue;
    let at = plain.indexOf(text);
    while (at >= 0 && ranges.some((range) => at < range.end && at + text.length > range.start)) {
      at = plain.indexOf(text, at + 1);
    }
    if (at >= 0) ranges.push({ start: at, end: at + text.length });
  }
  if (ranges.length === 0) return [...nodes];
  ranges.sort((a, b) => b.start - a.start);
  let current: TextViewInline[] = [...nodes];
  for (const range of ranges) {
    const before = sliceInline(current, 0, range.start);
    const mid = sliceInline(current, range.start, range.end);
    const after = sliceInline(current, range.end, plain.length);
    if (mid.length === 0) continue;
    current = [...before, { type: "highlight", content: mid }, ...after];
  }
  return current;
}

function decorateBlocks(
  blocks: readonly TextViewBlock[],
  highlights: readonly BookAnnotation[],
): TextViewBlock[] {
  return blocks.map((block) => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return { ...block, content: decorateInline(block.content, highlights) };
      case "blockquote":
        return { ...block, children: decorateBlocks(block.children, highlights) };
      case "list":
        return {
          ...block,
          items: block.items.map((item) => ({
            ...item,
            children: decorateBlocks(item.children, highlights),
          })),
        };
      case "details":
        return {
          ...block,
          summary: decorateInline(block.summary, highlights),
          children: decorateBlocks(block.children, highlights),
        };
      case "table":
        return {
          ...block,
          head: block.head.map((cell) => ({
            ...cell,
            content: decorateInline(cell.content, highlights),
          })),
          rows: block.rows?.map((row) =>
            row.map((cell) => ({
              ...cell,
              content: decorateInline(cell.content, highlights),
            })),
          ),
        };
      case "codeBlock":
        if (block.content) {
          return { ...block, content: decorateInline(block.content, highlights) };
        }
        return block;
      default:
        return block;
    }
  });
}

/** The chapter's document with its highlights and notes wrapped as marks. */
export function decorateDocument(
  document: TextViewDocument,
  annotations: readonly BookAnnotation[],
  chapter: number,
): TextViewDocument {
  const highlights = annotations.filter(
    (item) =>
      item.chapter === chapter &&
      (item.kind === "highlight" || item.kind === "note") &&
      item.text.trim().length > 0,
  );
  if (highlights.length === 0) return document;
  return {
    ...document,
    blocks: decorateBlocks(document.blocks, highlights),
    ...(document.footnotes
      ? {
          footnotes: document.footnotes.map((footnote) => ({
            ...footnote,
            children: decorateBlocks(footnote.children, highlights),
          })),
        }
      : {}),
  };
}
