// Own pagination over measured line boxes. The native text engine still
// shapes and wraps each block; `<Text onTextLayout>` gives us its lines, and
// this module decides where pages break, without a height oracle or any
// measure/guess cycle.

export interface LayoutBlock {
  id: string;
  /** Number of laid-out lines; 0 for an atomic block (image, table, ...). */
  lines: number;
  /** The line height of the text block. */
  lineHeight: number;
  /** Total height of an atomic block. */
  height?: number;
  marginBefore: number;
  marginAfter: number;
  /** Keep the block on the same page as the start of the next one. */
  keepWithNext?: boolean;
  /** A paragraph-like block whose trailing gap may take flush-bottom slack. */
  flushable?: boolean;
}

export interface PageFragment {
  id: string;
  startLine: number;
  endLine: number;
  /** Starts after line 0: a continuation of a split block, so no new indent. */
  continued: boolean;
  /** Space above this fragment on its page, including flush-bottom slack. */
  gapBefore: number;
}

export interface LayoutPage {
  fragments: PageFragment[];
  /** Height used by the fragments including their gaps. */
  used: number;
}

export interface LayoutOptions {
  orphans?: number;
  widows?: number;
  /** Spread a page's bottom slack over paragraph-like gaps. */
  flushBottom?: boolean;
}

const EPSILON = 0.001;

function blockHeight(block: LayoutBlock): number {
  if (block.lines > 0) return block.lines * block.lineHeight;
  return Math.max(0, block.height ?? 0);
}

function minimumNextHeight(block: LayoutBlock, pageHeight: number, orphans: number): number {
  if (block.lines > 0) {
    const perPage = Math.max(1, Math.floor(pageHeight / Math.max(1, block.lineHeight)));
    const lines = Math.max(1, Math.min(block.lines, Math.min(orphans, perPage)));
    return lines * block.lineHeight;
  }
  const height = blockHeight(block);
  if (height <= 0) return 0;
  return Math.min(height, pageHeight);
}

/**
 * Packs measured blocks into pages. Text blocks split only at line
 * boundaries; atomic blocks move whole to the next page unless they are
 * taller than a full page, in which case they still get a page of their own
 * instead of being dropped.
 */
export function paginateLines(
  blocks: readonly LayoutBlock[],
  pageHeight: number,
  options: LayoutOptions = {},
): LayoutPage[] {
  const orphans = Math.max(1, options.orphans ?? 2);
  const widows = Math.max(1, options.widows ?? 2);
  const pages: LayoutPage[] = [];
  let page: LayoutPage = { fragments: [], used: 0 };
  let y = 0;
  let previous: LayoutBlock | null = null;
  const fullPage = Math.max(1, pageHeight);

  function startPage() {
    if (page.fragments.length > 0) pages.push(page);
    page = { fragments: [], used: 0 };
    y = 0;
  }

  function placeAtomic(block: LayoutBlock) {
    const height = blockHeight(block);
    const gap =
      y > 0 && previous ? Math.max(0, previous.marginAfter) + Math.max(0, block.marginBefore) : 0;
    if (y > 0 && y + gap + height > pageHeight + EPSILON) {
      startPage();
      placeAtomic(block);
      return;
    }
    page.fragments.push({
      id: block.id,
      startLine: 0,
      endLine: 0,
      continued: false,
      gapBefore: gap,
    });
    y += gap + height;
    page.used = y;
    previous = block;
  }

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const lines = Math.max(0, Math.floor(block.lines));
    if (lines === 0) {
      placeAtomic(block);
      continue;
    }

    const lineHeight = Math.max(1, block.lineHeight);
    const blockTotal = lines * lineHeight;
    let startLine = 0;

    while (startLine < lines) {
      const isContinuation = startLine > 0;
      const remaining = lines - startLine;
      let gap =
        y > 0 && previous && !isContinuation
          ? Math.max(0, previous.marginAfter) + Math.max(0, block.marginBefore)
          : 0;

      // A heading (or any keep-with-next block) should not sit alone at the
      // bottom of a page: keep room for the start of the next block.
      if (!isContinuation && startLine === 0 && block.keepWithNext && y > 0 && index + 1 < blocks.length) {
        const next = blocks[index + 1];
        const nextGap = Math.max(0, block.marginAfter) + Math.max(0, next.marginBefore);
        const nextNeed = minimumNextHeight(next, fullPage, orphans);
        if (y + gap + blockTotal + nextGap + nextNeed > pageHeight + EPSILON) {
          startPage();
          continue;
        }
      }

      // The rest of the block fits on this page.
      if (gap + remaining * lineHeight <= pageHeight - y + EPSILON) {
        page.fragments.push({
          id: block.id,
          startLine,
          endLine: lines,
          continued: isContinuation,
          gapBefore: gap,
        });
        y += gap + remaining * lineHeight;
        page.used = y;
        previous = block;
        startLine = lines;
        break;
      }

      let maxLines = Math.floor((pageHeight - y - gap + EPSILON) / lineHeight);
      if (maxLines <= 0) {
        if (y > 0) {
          startPage();
          continue;
        }
        // A line taller than the page: still advance one line per page.
        maxLines = 1;
      }
      let take = Math.min(remaining, maxLines);
      if (take >= remaining) {
        page.fragments.push({
          id: block.id,
          startLine,
          endLine: lines,
          continued: isContinuation,
          gapBefore: gap,
        });
        y += gap + remaining * lineHeight;
        page.used = y;
        previous = block;
        startLine = lines;
        break;
      }

      const linesPerFullPage = Math.max(1, Math.floor(pageHeight / lineHeight + EPSILON));
      const minStart = y > 0 ? orphans : 1;

      // An orphan: a paragraph that started on this page would leave fewer
      // than `orphans` lines here. Move the whole block to the next page.
      if (!isContinuation && startLine === 0 && y > 0 && take < orphans) {
        startPage();
        continue;
      }

      // A widow: the next page would start with fewer than `widows` lines.
      // Take fewer lines here when possible; otherwise move the whole block
      // when it fits on a fresh page.
      const after = remaining - take;
      if (after < widows) {
        const need = widows - after;
        const reduced = take - need;
        if (reduced >= Math.max(1, minStart)) {
          take = reduced;
        } else if (y > 0 && lines <= linesPerFullPage) {
          startPage();
          continue;
        }
      }

      if (!isContinuation && startLine === 0 && y > 0 && take < orphans) {
        startPage();
        continue;
      }
      if (take <= 0) {
        if (y > 0) {
          startPage();
          continue;
        }
        take = 1;
      }

      page.fragments.push({
        id: block.id,
        startLine,
        endLine: startLine + take,
        continued: isContinuation,
        gapBefore: gap,
      });
      y += gap + take * lineHeight;
      page.used = y;
      previous = block;
      startLine += take;

      if (startLine < lines) startPage();
    }
  }

  if (page.fragments.length > 0) pages.push(page);
  if (pages.length === 0) pages.push({ fragments: [], used: 0 });

  if (options.flushBottom && pages.length > 1) {
    const byId = new Map(blocks.map((block) => [block.id, block]));
    for (let p = 0; p < pages.length - 1; p += 1) {
      const current = pages[p];
      const slack = pageHeight - current.used;
      if (slack <= 0.5) continue;
      const gaps: number[] = [];
      for (let f = 0; f + 1 < current.fragments.length; f += 1) {
        const fragment = current.fragments[f];
        const block = byId.get(fragment.id);
        if (!block || !block.flushable) continue;
        if (fragment.endLine !== block.lines) continue;
        const next = current.fragments[f + 1];
        if (next.id === fragment.id && next.continued) continue;
        if (next.continued) continue;
        gaps.push(f + 1);
      }
      if (gaps.length === 0) continue;
      const bodyLine = Math.max(1, blocks.find((block) => block.lines > 0)?.lineHeight ?? 1);
      const extra = Math.min(slack / gaps.length, bodyLine * 0.1);
      if (extra <= 0) continue;
      for (const nextIndex of gaps) {
        current.fragments[nextIndex].gapBefore += extra;
      }
      current.used += extra * gaps.length;
    }
  }

  return pages;
}
