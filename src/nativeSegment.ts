// Virtual segment roots for the native layout pipeline. The markup lives in
// the Rust `quire-layout` split plan; TypeScript only carries an opaque marker
// plus stylesheet metadata to the layout job.

import { QuireLayout } from "quire-layout";

const nativeHtml = new WeakMap<NativeSegmentRoot, string>();
const nativeHandles = new WeakMap<NativeSegmentRoot, NativeSegmentHandle>();
const nativeImages = new WeakMap<NativeSegmentRoot, string>();

/** A segment whose HTML stays inside a native split plan until needed. */
export interface NativeSegmentHandle {
  /** Runs the native layout for this segment. */
  layout(optionsJson: string): string | null;
  /** Lists image sources referenced by this segment. */
  images(): string;
  /** Extracts the segment's plain text for error/placeholder messages. */
  text(): string;
  /** Materializes the segment HTML when needed. */
  html(): string;
}

export interface NativeSegmentRoot {
  readonly __nativeSegmentRoot: true;
}

function emptyRoot(): NativeSegmentRoot {
  return { __nativeSegmentRoot: true };
}

export function nativeSegmentRoot(html: string): NativeSegmentRoot {
  const root = emptyRoot();
  nativeHtml.set(root, html);
  return root;
}

export function nativeSegmentHandleRoot(handle: NativeSegmentHandle): NativeSegmentRoot {
  const root = emptyRoot();
  nativeHandles.set(root, handle);
  return root;
}

export function nativeSegmentHandle(root: NativeSegmentRoot): NativeSegmentHandle | null {
  return nativeHandles.get(root) ?? null;
}

export function nativeSegmentHtml(root: NativeSegmentRoot): string | null {
  const handle = nativeHandles.get(root);
  if (handle) return handle.html();
  return nativeHtml.get(root) ?? null;
}

/** Image source lookup is immutable for a root and can be reused across
    relayouts; scanning huge TXT chapters on every font change is wasted work. */
export function nativeSegmentImages(root: NativeSegmentRoot): string {
  const cached = nativeImages.get(root);
  if (cached !== undefined) return cached;
  const handle = nativeHandles.get(root);
  let raw: string;
  if (handle) {
    raw = handle.images();
  } else {
    const html = nativeHtml.get(root);
    raw = html === null || html === undefined ? "[]" : QuireLayout.flatFlowImages(html);
  }
  nativeImages.set(root, raw);
  return raw;
}

export function nativeSegmentText(root: NativeSegmentRoot): string {
  const handle = nativeHandles.get(root);
  if (handle) return handle.text();
  const html = nativeHtml.get(root);
  if (html === null || html === undefined) return "";
  try {
    const parsed = JSON.parse(
      QuireLayout.extractSearchText(html, "epub", ""),
    ) as { plain?: string };
    return parsed.plain ?? "";
  } catch {
    return "";
  }
}
