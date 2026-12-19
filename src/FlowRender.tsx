// Native rendering of our flow layout: every primitive is absolutely
// positioned in one continuous chapter flow; a page clips a window of that
// flow with a negative top offset instead of re-rendering paragraph slices.

import { effect, Image, Text, View, type Accessor, type TextStyle, type ViewStyle } from "nsh";
import type { TextLayoutLine } from "nsh/types";
import {
  inlineTextStyle,
  toTextStyle,
  type FlowBuild,
  type FlowLayout,
  type InlineNode,
  type LayoutImage,
  type LayoutPrimitive,
  type LayoutText,
  type MeasureRequest,
  type PagePlan,
  type TextMeasure,
  SCROLL_BUCKET_HEIGHT,
  sliceInlineNodes,
} from "./flowlayout";
import type { Palette } from "./theme";
import type { ComputedStyle } from "./docstyle";

export interface InlineHandlers {
  onLink?: (url: string) => void;
  onLinkLongPress?: (url: string) => void;
  onImage?: (image: { src: string; alt?: string }) => void;
}

function groupStyle(style: ComputedStyle, highlight: string | undefined, palette: Palette): TextStyle {
  const base = inlineTextStyle(style, palette);
  if (highlight) base.backgroundColor = highlight;
  else if (style.backgroundColor) base.backgroundColor = style.backgroundColor;
  if (style.paddingLeft || style.paddingRight) {
    const px = style.paddingLeft.px + style.paddingRight.px;
    if (px > 0) base.paddingHorizontal = Math.round(px);
  }
  if (style.borderRadius > 0 && base.backgroundColor) base.borderRadius = style.borderRadius;
  return base;
}

export function renderInline(
  nodes: readonly InlineNode[],
  palette: Palette,
  handlers: InlineHandlers,
  link?: { href: string },
): ReturnType<typeof Text>[] {
  const out: ReturnType<typeof Text>[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text": {
        // A block's background and padding are already drawn by its box;
        // text nodes carry the parent's whole computed style, so only an
        // annotation highlight needs a span around the string.
        if (node.highlight) {
          out.push(
            <Text style={groupStyle(node.style, node.highlight, palette)}>{node.text}</Text>,
          );
        } else {
          out.push(node.text);
        }
        break;
      }
      case "br":
        out.push("\n");
        break;
      case "group": {
        const style = groupStyle(node.style, node.highlight, palette);
        const href = node.href;
        const activeLink = href ? { href } : link;
        const children = renderInline(node.children, palette, handlers, activeLink);
        if (href) {
          out.push(
            <Text
              style={style}
              onPress={() => handlers.onLink?.(href)}
              onLongPress={() => handlers.onLinkLongPress?.(href)}
              onContextMenu={() => handlers.onLinkLongPress?.(href)}
            >
              {children}
            </Text>,
          );
        } else {
          out.push(<Text style={style}>{children}</Text>);
        }
        break;
      }
      case "image":
        out.push(
          <Image
            src={node.src}
            accessibilityLabel={node.alt || undefined}
            copyText={node.alt || undefined}
            style={{
              width: node.width,
              height: node.height,
              objectFit: "contain",
              verticalAlign: node.style.verticalAlign === "middle" ? "middle" : "baseline",
            }}
            onPress={
              link
                ? () => handlers.onLink?.(link.href)
                : handlers.onImage
                  ? () => handlers.onImage?.({ src: node.src, alt: node.alt })
                  : undefined
            }
            onLongPress={link ? () => handlers.onLinkLongPress?.(link.href) : undefined}
            onContextMenu={link ? () => handlers.onLinkLongPress?.(link.href) : undefined}
          />,
        );
        break;
      case "ruby": {
        const base = renderInline(node.base, palette, handlers, link);
        const baseStyle = inlineTextStyle(node.style, palette);
        const rtSize = Math.max(6, node.style.fontSize * 0.52);
        out.push(
          <View
            style={{
              flexDirection: "column",
              alignItems: "center",
              verticalAlign: "baseline",
              marginLeft: 0,
              marginRight: 0,
            }}
          >
            <Text style={{ ...baseStyle, lineHeight: node.style.lineHeight }}>{base}</Text>
            <Text
              allowFontScaling={false}
              style={{
                fontSize: rtSize,
                lineHeight: Math.max(6, rtSize * 1.05),
                color: node.style.color,
              }}
            >
              {node.rt}
            </Text>
          </View>,
        );
        break;
      }
    }
  }
  return out;
}

/** Keep a measurement request from hanging forever if the native text view
    never reports its layout. */
const MEASURE_TIMEOUT = 3000;

/** The offscreen measuring pass for one text block. */
export function MeasureFlowText(props: {
  version: number | string;
  request: MeasureRequest;
  palette: Palette;
  onMeasure: (version: number | string, id: string, measure: TextMeasure) => void;
}) {
  const request = props.request;
  const fontSize =
    typeof request.textStyle.fontSize === "number" ? request.textStyle.fontSize : 16;
  const lineHeight =
    typeof request.textStyle.lineHeight === "number" && request.textStyle.lineHeight > 0
      ? request.textStyle.lineHeight
      : fontSize * 1.4;
  let reported: TextLayoutLine[] = [];
  let sawLines = false;
  let sawHeight = false;
  let measuredHeight = 0;
  let emitted = false;

  const emitMeasured = (lines: TextLayoutLine[], height: number) => {
    if (emitted) return;
    emitted = true;
    const measured: TextMeasure = {
      lines: lines.map((line, index) => {
        const bounds = line.bounds;
        const x = bounds?.origin?.x ?? 0;
        const y = bounds?.origin?.y ?? index * lineHeight;
        const width = bounds?.size?.width ?? request.width;
        const lineBoxHeight = bounds?.size?.height ?? lineHeight;
        return {
          text: line.text,
          x,
          y,
          width,
          height: lineBoxHeight > 0 ? lineBoxHeight : lineHeight,
          ascender: line.ascender,
          descender: line.descender,
        };
      }),
      height: height > 0 ? height : Math.max(lineHeight, lines.length * lineHeight),
    };
    props.onMeasure(props.version, request.id, measured);
  };

  const emit = () => {
    if (emitted || !sawLines || !sawHeight) return;
    let lines = reported;
    const expected = Math.max(1, Math.round(measuredHeight / Math.max(1, lineHeight)));
    if (lines.length <= 1 && expected > 1) {
      lines = containsInlineImage(request.nodes)
        ? [{
            text: request.plain,
            bounds: {
              origin: { x: 0, y: 0 },
              size: { width: request.width, height: measuredHeight },
            },
            ascender: lineHeight * 0.8,
            descender: lineHeight * 0.2,
            capHeight: lineHeight * 0.7,
            xHeight: lineHeight * 0.5,
          }]
        : synthesizeLines(request.plain, request.width, lineHeight, expected);
    }
    emitMeasured(lines, measuredHeight);
  };

  const emitFallback = () => {
    if (emitted) return;
    const plain = request.plain;
    const charsPerLine = Math.max(1, Math.floor(request.width / Math.max(1, fontSize)));
    const count = Math.max(1, Math.ceil(Math.max(1, plain.length) / charsPerLine));
    emitMeasured(
      synthesizeLines(plain, request.width, lineHeight, count),
      measuredHeight > 0 ? measuredHeight : count * lineHeight,
    );
  };

  effect(() => {
    const timer = setTimeout(emitFallback, MEASURE_TIMEOUT);
    return () => clearTimeout(timer);
  });

  return (
    <Text
      style={{ ...request.textStyle, width: request.width }}
      onLayout={(event) => {
        if (event.bounds.size.height <= 0) return;
        measuredHeight = event.bounds.size.height;
        sawHeight = true;
        emit();
      }}
      onTextLayout={(event) => {
        reported = event.lines;
        sawLines = true;
        emit();
      }}
    >
      {request.nodes.length === 0
        ? request.plain
        : renderInline(request.nodes, props.palette, {})}
    </Text>
  );
}

/** Shared offscreen measurement pass for a list of text requests. */
export function MeasurePass(props: {
  version: Accessor<number | string>;
  requests: Accessor<readonly MeasureRequest[]>;
  palette: Accessor<Palette>;
  onMeasure: (version: number | string, id: string, measure: TextMeasure) => void;
}) {
  return (
    <Each of={props.requests()} key={(request) => `${props.version()}:${request.id}`}>
      {(request) => (
        <MeasureFlowText
          version={props.version()}
          request={request()}
          palette={props.palette()}
          onMeasure={props.onMeasure}
        />
      )}
    </Each>
  );
}

function containsInlineImage(nodes: readonly InlineNode[]): boolean {
  for (const node of nodes) {
    if (node.type === "image") return true;
    if (node.type === "group" && containsInlineImage(node.children)) return true;
    if (node.type === "ruby") {
      if (containsInlineImage(node.base)) return true;
    }
  }
  return false;
}

function synthesizeLines(
  plain: string,
  width: number,
  lineHeight: number,
  count: number,
): TextLayoutLine[] {
  const lines: TextLayoutLine[] = [];
  const total = Math.max(1, count);
  const chars = Math.max(1, Math.ceil(plain.length / total));
  for (let index = 0; index < total; index += 1) {
    const text = plain.slice(index * chars, (index + 1) * chars);
    lines.push({
      text,
      bounds: {
        origin: { x: 0, y: index * lineHeight },
        size: { width: Math.min(width, text.length * 8), height: lineHeight },
      },
      ascender: lineHeight * 0.8,
      descender: lineHeight * 0.2,
      capHeight: lineHeight * 0.7,
      xHeight: lineHeight * 0.5,
    });
  }
  return lines;
}

function resolveBorderColor(color: string | null, fallback: string): string {
  if (!color) return fallback;
  const lower = color.toLowerCase();
  if (lower === "currentcolor" || lower === "inherit") return fallback;
  return color;
}

function boxViewStyle(style: ComputedStyle, palette: Palette): ViewStyle {
  const result: ViewStyle = {
    position: "absolute",
    pointerEvents: "none",
  };
  if (style.backgroundColor) result.backgroundColor = style.backgroundColor;
  if (style.borderRadius > 0) result.borderRadius = style.borderRadius;
  if (style.opacity < 1) result.opacity = style.opacity;
  const topW = style.borderTopStyle === "none" || style.borderTopStyle === "hidden" ? 0 : style.borderTopWidth;
  const rightW = style.borderRightStyle === "none" || style.borderRightStyle === "hidden" ? 0 : style.borderRightWidth;
  const bottomW = style.borderBottomStyle === "none" || style.borderBottomStyle === "hidden" ? 0 : style.borderBottomWidth;
  const leftW = style.borderLeftStyle === "none" || style.borderLeftStyle === "hidden" ? 0 : style.borderLeftWidth;
  if (topW > 0) {
    result.borderTopWidth = topW;
    result.borderTopColor = resolveBorderColor(style.borderTopColor, style.color || palette.foreground);
  }
  if (rightW > 0) {
    result.borderRightWidth = rightW;
    result.borderRightColor = resolveBorderColor(style.borderRightColor, style.color || palette.foreground);
  }
  if (bottomW > 0) {
    result.borderBottomWidth = bottomW;
    result.borderBottomColor = resolveBorderColor(style.borderBottomColor, style.color || palette.foreground);
  }
  if (leftW > 0) {
    result.borderLeftWidth = leftW;
    result.borderLeftColor = resolveBorderColor(style.borderLeftColor, style.color || palette.foreground);
  }
  if (topW + rightW + bottomW + leftW > 0) {
    const bs = style.borderTopStyle;
    result.borderStyle =
      bs === "dashed" || bs === "dotted" || bs === "solid" ? bs : "solid";
  }
  if (style.overflow === "hidden") result.overflow = "hidden";
  return result;
}

function PrimitiveView(props: {
  primitive: LayoutPrimitive;
  offset: number;
  palette: Palette;
  handlers: InlineHandlers;
}) {
  const primitive = props.primitive;
  const offset = props.offset;
  if (primitive.kind === "box") {
    const style = boxViewStyle(primitive.style, props.palette);
    return (
      <View
        style={{
          ...style,
          left: primitive.x,
          top: primitive.y - offset,
          width: primitive.width,
          height: primitive.height,
          opacity: primitive.opacity !== undefined ? primitive.opacity : style.opacity,
        }}
      />
    );
  }
  if (primitive.kind === "image") {
    const image = primitive as LayoutImage;
    const link = image.href;
    return (
      <Image
        src={image.src}
        accessibilityLabel={image.alt || undefined}
        copyText={image.alt || undefined}
        style={{
          position: "absolute",
          left: image.x,
          top: image.y - offset,
          width: image.width,
          height: image.height,
          objectFit: "contain",
          opacity: image.hidden ? 0 : 1,
        }}
        onPress={
          link
            ? () => props.handlers.onLink?.(link)
            : props.handlers.onImage
              ? () => props.handlers.onImage?.({ src: image.src, alt: image.alt })
              : undefined
        }
        onLongPress={link ? () => props.handlers.onLinkLongPress?.(link) : undefined}
        onContextMenu={link ? () => props.handlers.onLinkLongPress?.(link) : undefined}
      />
    );
  }
  const text = primitive as LayoutText;
  const rootStyle = toTextStyle(
    text.style,
    props.palette,
    maxIndent(text.style.textIndent, text.width),
  );
  if (text.hidden) rootStyle.visibility = "hidden";
  const top = text.y - offset;
  const marker = text.marker;
  return (
    <>
      {marker ? (
        <Text
          allowFontScaling={false}
          style={{
            position: "absolute",
            left: marker.x,
            top: marker.y - offset,
            width: marker.width,
            textAlign: "right",
            fontSize: marker.style.fontSize,
            lineHeight: marker.style.lineHeight,
            color: marker.style.color || props.palette.foreground,
            visibility: text.hidden ? "hidden" : "visible",
          }}
        >
          {marker.text}
        </Text>
      ) : null}
      <Text
        style={{
          ...rootStyle,
          position: "absolute",
          left: text.x,
          top,
          width: text.width,
        }}
      >
        {renderInline(text.node.nodes, props.palette, props.handlers)}
      </Text>
    </>
  );
}

function maxIndent(value: ComputedStyle["textIndent"], width: number): number {
  if (!value) return 0;
  const px = value.px + value.pct * width;
  return Math.max(0, px);
}

interface PageTextFragment {
  text: LayoutText;
  startLine: number;
  endLine: number;
  startOffset?: number;
  endOffset?: number;
  lineY?: number;
}

function textFragmentsForPage(layout: FlowLayout, page: PagePlan): PageTextFragment[] {
  if (page.nativePage && layout.nativeTextAt) {
    const [firstBlock, firstLine, firstChar, lastBlock, lastEndLine, lastChar] =
      page.nativePage;
    const fragments: PageTextFragment[] = [];
    if (firstBlock < 0 || lastBlock < 0) return fragments;
    const add = (
      block: number,
      startLine: number,
      endLine: number,
      startOffset: number,
      endOffset: number,
      lineIndex: number,
    ) => {
      const text = layout.nativeTextAt!(block);
      if (!text || endLine <= startLine) return;
      const lineHeight =
        text.nativeLineHeight ??
        text.height / Math.max(1, text.nativeLineCount ?? 1);
      fragments.push({
        text,
        startLine,
        endLine,
        startOffset,
        endOffset,
        lineY: lineIndex * lineHeight,
      });
    };
    if (firstBlock === lastBlock) {
      add(firstBlock, firstLine, lastEndLine, firstChar, lastChar, firstLine);
      return fragments;
    }
    const first = layout.nativeTextAt(firstBlock);
    if (first) {
      add(
        firstBlock,
        firstLine,
        first.nativeLineCount ?? firstLine + 1,
        firstChar,
        first.node.plain.length,
        firstLine,
      );
    }
    for (let block = firstBlock + 1; block < lastBlock; block += 1) {
      const text = layout.nativeTextAt(block);
      if (!text) continue;
      add(
        block,
        0,
        text.nativeLineCount ?? 0,
        0,
        text.node.plain.length,
        0,
      );
    }
    add(lastBlock, 0, lastEndLine, 0, lastChar, 0);
    return fragments;
  }
  if (page.fragments && layout.nativeTextAt) {
    const fragments: PageTextFragment[] = [];
    for (const fragment of page.fragments) {
      const text = layout.nativeTextAt(fragment.block);
      if (!text) continue;
      fragments.push({
        text,
        startLine: fragment.startLine,
        endLine: fragment.endLine,
        ...(fragment.start !== undefined ? { startOffset: fragment.start } : {}),
        ...(fragment.end !== undefined ? { endOffset: fragment.end } : {}),
        ...(fragment.lineY !== undefined ? { lineY: fragment.lineY } : {}),
      });
    }
    return fragments;
  }
  const spans = new Map<string, { start: number; end: number }>();
  const last = Math.min(page.endUnit, layout.units.length);
  for (let index = Math.max(0, page.firstUnit); index < last; index += 1) {
    const unit = layout.units[index];
    if (unit.kind !== "line" || !unit.blockId || unit.lineIndex === undefined) continue;
    const span = spans.get(unit.blockId);
    if (!span) {
      spans.set(unit.blockId, { start: unit.lineIndex, end: unit.lineIndex + 1 });
    } else {
      if (unit.lineIndex < span.start) span.start = unit.lineIndex;
      if (unit.lineIndex + 1 > span.end) span.end = unit.lineIndex + 1;
    }
  }
  const fragments: PageTextFragment[] = [];
  for (const [id, span] of spans) {
    const text = layout.texts.get(id);
    if (!text || text.lines.length === 0) continue;
    const startLine = Math.max(0, Math.min(span.start, text.lines.length - 1));
    const endLine = Math.max(startLine + 1, Math.min(span.end, text.lines.length));
    fragments.push({ text, startLine, endLine });
  }
  fragments.sort((a, b) => a.text.y - b.text.y || a.startLine - b.startLine);
  return fragments;
}

function fragmentContent(
  text: LayoutText,
  startLine: number,
  endLine: number,
): InlineNode[] {
  const first = text.ranges?.[startLine];
  const last = text.ranges?.[endLine - 1];
  if (first && last) {
    return sliceInlineNodes(text.node.nodes, first.start, last.end);
  }
  const plain = text.lines
    .slice(startLine, endLine)
    .map((line) => line.text)
    .join("");
  return plain.length > 0 ? [{ type: "text", text: plain, style: text.style }] : [];
}

function PageTextView(props: {
  fragment: PageTextFragment;
  pageStart: number;
  palette: Palette;
  handlers: InlineHandlers;
}) {
  const { text, startLine, endLine } = props.fragment;
  const lineY =
    props.fragment.lineY !== undefined
      ? props.fragment.lineY
      : (text.lines[startLine]?.y ?? 0);
  const top = text.y + lineY - props.pageStart;
  const rootStyle = toTextStyle(
    text.style,
    props.palette,
    startLine === 0 ? maxIndent(text.style.textIndent, text.width) : 0,
  );
  if (text.hidden) rootStyle.visibility = "hidden";
  const content =
    props.fragment.startOffset !== undefined && props.fragment.endOffset !== undefined
      ? sliceInlineNodes(text.node.nodes, props.fragment.startOffset, props.fragment.endOffset)
      : fragmentContent(text, startLine, endLine);
  const marker = startLine === 0 ? text.marker : undefined;
  return (
    <>
      {marker ? (
        <Text
          allowFontScaling={false}
          style={{
            position: "absolute",
            left: marker.x,
            top: marker.y - props.pageStart,
            width: marker.width,
            textAlign: "right",
            fontSize: marker.style.fontSize,
            lineHeight: marker.style.lineHeight,
            color: marker.style.color || props.palette.foreground,
            visibility: text.hidden ? "hidden" : "visible",
          }}
        >
          {marker.text}
        </Text>
      ) : null}
      <Text
        style={{
          ...rootStyle,
          position: "absolute",
          left: text.x,
          top,
          width: text.width,
        }}
      >
        {renderInline(content, props.palette, props.handlers)}
      </Text>
    </>
  );
}

/**
 * Renders one page: only the break units assigned to it by pagination, not a
 * full-height clip of every primitive intersecting the page window. Text
 * blocks are sliced at their measured line boundaries, so a line never leaks
 * from one page into the next.
 */
function indexKey(item: LayoutPrimitive): string {
  if (item.kind === "box") return item.style.display + Math.round(item.width);
  return item.kind;
}

export function FlowLayer(props: {
  layout: FlowLayout;
  page: PagePlan;
  height: number;
  clip: boolean;
  palette: Palette;
  handlers: InlineHandlers;
}) {
  const page = props.page;
  const pageStart = page.start;
  const pageEnd = Math.max(pageStart, page.end);
  const fragments = textFragmentsForPage(props.layout, page);
  const items = props.layout.primitives.filter((item) => {
    if (item.kind === "text") return false;
    return item.y < pageEnd && item.y + Math.max(1, item.height) > pageStart;
  });
  return (
    <View
      style={{
        position: "relative",
        width: props.layout.width,
        height: props.height,
        overflow: props.clip ? "hidden" : "visible",
      }}
    >
      <Each
        of={items}
        key={(item) =>
          `${item.kind}:${item.kind === "image" ? item.id : `${Math.round(item.x)}:${Math.round(item.y)}:${Math.round(item.height)}:${indexKey(item)}`}`
        }
      >
        {(item) => (
          <PrimitiveView
            primitive={item()}
            offset={pageStart}
            palette={props.palette}
            handlers={props.handlers}
          />
        )}
      </Each>
      <Each
        of={fragments}
        key={(fragment) => `${fragment.text.id}:${fragment.startLine}:${fragment.endLine}`}
      >
        {(fragment) => (
          <PageTextView
            fragment={fragment()}
            pageStart={pageStart}
            palette={props.palette}
            handlers={props.handlers}
          />
        )}
      </Each>
    </View>
  );
}

const scrollBucketCache = new WeakMap<readonly LayoutPrimitive[], Map<number, number[]>>();

function scrollBuckets(primitives: readonly LayoutPrimitive[]): Map<number, number[]> {
  const cached = scrollBucketCache.get(primitives);
  if (cached) return cached;
  const buckets = new Map<number, number[]>();
  for (let index = 0; index < primitives.length; index += 1) {
    const item = primitives[index];
    const height = Math.max(1, item.height);
    const first = Math.max(0, Math.floor(item.y / SCROLL_BUCKET_HEIGHT));
    const last = Math.max(first, Math.floor((item.y + height) / SCROLL_BUCKET_HEIGHT));
    for (let bucket = first; bucket <= last; bucket += 1) {
      const list = buckets.get(bucket);
      if (list) list.push(index);
      else buckets.set(bucket, [index]);
    }
  }
  scrollBucketCache.set(primitives, buckets);
  return buckets;
}

/** Primitives intersecting a row-local y window, in original draw order.
    A FlowLayout carries its incrementally built buckets; a bare primitive
    array gets a cached index instead. */
export function primitivesInRange(
  source: FlowLayout | readonly LayoutPrimitive[],
  top: number,
  bottom: number,
): LayoutPrimitive[] {
  const isLayout = !Array.isArray(source);
  const layout = isLayout ? (source as FlowLayout) : null;
  const primitives = layout ? layout.primitives : (source as readonly LayoutPrimitive[]);
  if (primitives.length === 0 || bottom <= top) return [];
  const buckets = layout?.scrollBuckets ?? scrollBuckets(primitives);
  const first = Math.max(0, Math.floor(top / SCROLL_BUCKET_HEIGHT));
  const last = Math.floor(bottom / SCROLL_BUCKET_HEIGHT);
  const found = new Set<number>();
  for (let bucket = first; bucket <= last; bucket += 1) {
    const list = buckets.get(bucket);
    if (!list) continue;
    for (const index of list) {
      const item = primitives[index];
      if (!item) continue;
      const height = Math.max(1, item.height);
      if (item.y < bottom && item.y + height > top) found.add(index);
    }
  }
  return [...found]
    .sort((a, b) => a - b)
    .map((index) => primitives[index]);
}

/** Full chapter flow for seamless scrolling; can render a visible subset. */
export function FlowScrollView(props: {
  layout: FlowLayout;
  items?: LayoutPrimitive[] | null;
  palette: Palette;
  handlers: InlineHandlers;
}) {
  return (
    <View style={{ position: "relative", width: props.layout.width, height: props.layout.height }}>
      <Each
        of={props.items ?? props.layout.primitives}
        key={(item) =>
          item.kind === "text" || item.kind === "image"
            ? `${item.kind}:${item.id}`
            : `${item.kind}:${Math.round(item.x)}:${Math.round(item.y)}:${Math.round(item.height)}:${item.style.display}:${Math.round(item.width)}`
        }
      >
        {(item) => (
          <PrimitiveView
            primitive={item()}
            offset={0}
            palette={props.palette}
            handlers={props.handlers}
          />
        )}
      </Each>
    </View>
  );
}

/** Collects the measurement requests still without a result. */
export function pendingMeasures(
  build: FlowBuild,
  measured: Map<string, TextMeasure>,
): MeasureRequest[] {
  return build.measures.filter((request) => !measured.has(request.id));
}
