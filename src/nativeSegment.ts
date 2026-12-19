// Virtual segment roots for the native DOM/CSS/flow pipeline. The TypeScript
// layout functions only see a marker root plus its style sheets; the actual
// markup lives in the Rust `quire-layout` split plan. If the chapter uses
// unsupported markup the layout flow materializes the segment HTML once and
// falls back to the TypeScript engine.

import type { StyleNode } from "./css";

const nativeHtml = new WeakMap<StyleNode, string>();
const nativeHandles = new WeakMap<StyleNode, NativeSegmentHandle>();

/** A segment whose HTML stays inside a native split plan until needed. */
export interface NativeSegmentHandle {
  /** Runs the self-measured native flat layout for this segment. */
  layout(optionsJson: string): string | null;
  /** Materializes the segment HTML for the JS fallback path. */
  html(): string;
}

function emptyRoot(): StyleNode {
  return {
    type: "element",
    tag: "#document",
    attrs: {},
    children: [],
    parent: null,
  };
}

export function nativeSegmentRoot(html: string): StyleNode {
  const root = emptyRoot();
  nativeHtml.set(root, html);
  return root;
}

export function nativeSegmentHandleRoot(handle: NativeSegmentHandle): StyleNode {
  const root = emptyRoot();
  nativeHandles.set(root, handle);
  return root;
}

export function nativeSegmentHandle(root: StyleNode): NativeSegmentHandle | null {
  return nativeHandles.get(root) ?? null;
}

export function nativeSegmentHtml(root: StyleNode): string | null {
  const handle = nativeHandles.get(root);
  if (handle) return handle.html();
  return nativeHtml.get(root) ?? null;
}
