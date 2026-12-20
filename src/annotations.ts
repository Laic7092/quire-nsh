import { Storage } from "nsh";

export type AnnotationKind = "bookmark" | "highlight" | "note";

export interface BookAnnotation {
  id: string;
  kind: AnnotationKind;
  chapter: number;
  fraction: number;
  start?: number | null;
  text: string;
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
