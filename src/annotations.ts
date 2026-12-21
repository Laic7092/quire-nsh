import { Storage } from "nsh";

export type AnnotationKind = "bookmark" | "highlight" | "note";

export interface BookAnnotation {
  id: string;
  kind: AnnotationKind;
  chapter: number;
  fraction: number;
  start?: number | null;
  blockId?: string;
  blockOffset?: number;
  endBlockId?: string;
  endBlockOffset?: number;
  text: string;
  note?: string;
  createdAt: number;
}

export interface SelectionInfo {
  chapter: number;
  text: string;
  start: number | null;
  blockId?: string;
  blockOffset?: number;
  endBlockId?: string;
  endBlockOffset?: number;
}

export interface SelectionAnchor {
  blockId?: string;
  blockOffset?: number;
  endBlockId?: string;
  endBlockOffset?: number;
}

export function selectionAnchorOf(selection: SelectionInfo): SelectionAnchor {
  const start = validAnchor(selection.blockId, selection.blockOffset);
  if (!start) return {};
  const end = validAnchor(selection.endBlockId, selection.endBlockOffset);
  return {
    ...start,
    ...(end && selection.endBlockOffset && selection.endBlockOffset > 0
      ? { endBlockId: end.blockId, endBlockOffset: end.blockOffset }
      : {}),
  };
}

export function selectionOfAnnotation(annotation: BookAnnotation): SelectionInfo {
  return {
    chapter: annotation.chapter,
    text: annotation.text,
    start: annotation.start ?? null,
    ...(annotation.blockId !== undefined ? { blockId: annotation.blockId } : {}),
    ...(annotation.blockOffset !== undefined ? { blockOffset: annotation.blockOffset } : {}),
    ...(annotation.endBlockId !== undefined ? { endBlockId: annotation.endBlockId } : {}),
    ...(annotation.endBlockOffset !== undefined
      ? { endBlockOffset: annotation.endBlockOffset }
      : {}),
  };
}

function validAnchor(
  blockId: unknown,
  blockOffset: unknown,
): { blockId: string; blockOffset: number } | null {
  if (typeof blockId !== "string" || blockId.length === 0) return null;
  if (
    typeof blockOffset !== "number" ||
    !Number.isFinite(blockOffset) ||
    blockOffset < 0
  ) {
    return null;
  }
  return { blockId, blockOffset: Math.floor(blockOffset) };
}

export function sameHighlightRegion(
  annotation: BookAnnotation,
  selection: {
    chapter: number;
    text: string;
    start?: number | null;
    blockId?: string;
    blockOffset?: number;
    endBlockId?: string;
    endBlockOffset?: number;
  },
): boolean {
  if (annotation.chapter !== selection.chapter) return false;
  if (annotation.text.trim() !== selection.text.trim()) return false;
  const existing = validAnchor(annotation.blockId, annotation.blockOffset);
  const selected = validAnchor(selection.blockId, selection.blockOffset);
  if (existing || selected) {
    if (
      !existing ||
      !selected ||
      existing.blockId !== selected.blockId ||
      existing.blockOffset !== selected.blockOffset
    ) {
      return false;
    }
    const existingEnd = validAnchor(annotation.endBlockId, annotation.endBlockOffset);
    const selectedEnd = validAnchor(selection.endBlockId, selection.endBlockOffset);
    if (existingEnd && selectedEnd) {
      return (
        existingEnd.blockId === selectedEnd.blockId &&
        existingEnd.blockOffset === selectedEnd.blockOffset
      );
    }
    return true;
  }
  const aStart = typeof annotation.start === "number" ? annotation.start : null;
  const bStart = typeof selection.start === "number" ? selection.start : null;
  return aStart === bStart;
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
    return parsed.filter(isAnnotation).map((item) => {
      const start = validAnchor(item.blockId, item.blockOffset);
      const rawEnd = validAnchor(item.endBlockId, item.endBlockOffset);
      const end = start ? rawEnd : null;
      return {
        ...item,
        chapter: Math.max(0, Math.floor(item.chapter)),
        fraction: Math.min(1, Math.max(0, item.fraction ?? 0)),
        note: typeof item.note === "string" ? item.note : undefined,
        createdAt: item.createdAt ?? 0,
        blockId: start?.blockId,
        blockOffset: start?.blockOffset,
        endBlockId: end?.blockId,
        endBlockOffset: end?.blockOffset,
      };
    });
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
