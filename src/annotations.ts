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
  updatedAt?: number;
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
const REMOVED_KEY = "quire.annotations.removed";

export type AnnotationRemovals = Record<string, Record<string, number>>;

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

export function parseAnnotations(value: unknown): BookAnnotation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isAnnotation).map((item) => {
    const start = validAnchor(item.blockId, item.blockOffset);
    const rawEnd = validAnchor(item.endBlockId, item.endBlockOffset);
    const end = start ? rawEnd : null;
    const createdAt = Math.max(0, Number(item.createdAt) || 0);
    return {
      ...item,
      chapter: Math.max(0, Math.floor(item.chapter)),
      fraction: Math.min(1, Math.max(0, item.fraction ?? 0)),
      note: typeof item.note === "string" ? item.note : undefined,
      createdAt,
      updatedAt: Math.max(0, Number(item.updatedAt) || createdAt),
      blockId: start?.blockId,
      blockOffset: start?.blockOffset,
      endBlockId: end?.blockId,
      endBlockOffset: end?.blockOffset,
    };
  });
}

export async function loadAnnotations(bookId: string): Promise<BookAnnotation[]> {
  const raw = await Storage.getItem(annotationKey(bookId));
  if (!raw) return [];
  try {
    return parseAnnotations(JSON.parse(raw));
  } catch {
    return [];
  }
}

function annotationSignature(item: BookAnnotation): string {
  return JSON.stringify([
    item.kind,
    item.chapter,
    item.fraction,
    item.start ?? null,
    item.blockId ?? null,
    item.blockOffset ?? null,
    item.endBlockId ?? null,
    item.endBlockOffset ?? null,
    item.text,
    item.note ?? null,
    item.createdAt ?? 0,
  ]);
}

export function parseAnnotationRemovals(value: unknown): AnnotationRemovals {
  const out: AnnotationRemovals = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [bookId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row: Record<string, number> = {};
    for (const [id, at] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof id === "string" && typeof at === "number" && Number.isFinite(at)) {
        row[id] = at;
      }
    }
    if (Object.keys(row).length > 0) out[bookId] = row;
  }
  return out;
}

export async function loadAnnotationRemovals(): Promise<AnnotationRemovals> {
  const raw = await Storage.getItem(REMOVED_KEY);
  if (!raw) return {};
  try {
    return parseAnnotationRemovals(JSON.parse(raw));
  } catch {
    return {};
  }
}

export async function saveAnnotationRemovals(removals: AnnotationRemovals): Promise<void> {
  if (Object.keys(removals).length === 0) {
    await Storage.removeItem(REMOVED_KEY);
    return;
  }
  await Storage.setItem(REMOVED_KEY, JSON.stringify(removals));
}

export async function saveAnnotations(
  bookId: string,
  annotations: BookAnnotation[],
): Promise<void> {
  const previous = await loadAnnotations(bookId);
  const previousById = new Map(previous.map((item) => [item.id, item]));
  const now = Date.now();
  const nextIds = new Set(annotations.map((item) => item.id));
  const stamped = annotations.map((item) => {
    const old = previousById.get(item.id);
    if (old && annotationSignature(old) === annotationSignature(item)) {
      return { ...item, updatedAt: old.updatedAt ?? old.createdAt ?? now };
    }
    return { ...item, updatedAt: now, createdAt: item.createdAt ?? now };
  });
  await Storage.setItem(annotationKey(bookId), JSON.stringify(stamped));
  const removed = previous.filter((item) => !nextIds.has(item.id));
  if (removed.length > 0) {
    const removals = await loadAnnotationRemovals();
    const row = { ...(removals[bookId] ?? {}) };
    for (const item of removed) row[item.id] = now;
    removals[bookId] = row;
    await saveAnnotationRemovals(removals);
  }
}

export async function applySyncedAnnotations(
  active: Record<string, BookAnnotation[]>,
  removals: AnnotationRemovals,
  bookIds: Iterable<string>,
): Promise<void> {
  const ids = new Set<string>(Object.keys(active));
  for (const id of Object.keys(removals)) ids.add(id);
  for (const id of bookIds) ids.add(id);
  for (const id of ids) {
    const list = active[id] ?? [];
    if (list.length > 0) {
      await Storage.setItem(annotationKey(id), JSON.stringify(list));
    } else {
      await Storage.removeItem(annotationKey(id));
    }
  }
  await saveAnnotationRemovals(removals);
}

export async function clearAnnotations(bookId: string): Promise<void> {
  await Storage.removeItem(annotationKey(bookId));
  const removals = await loadAnnotationRemovals();
  if (removals[bookId]) {
    delete removals[bookId];
    await saveAnnotationRemovals(removals);
  }
}

export function newAnnotationId(): string {
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
