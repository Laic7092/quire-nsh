// Native rendering of our flow layout: every primitive is absolutely
// positioned in one continuous chapter flow; a page clips a window of that
// flow with a negative top offset instead of re-rendering paragraph slices.

import { Image, Text, View, type TextStyle, type ViewStyle } from "nsh";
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
  type TextMeasure,
} from "./flowlayout";
import type { Palette } from "./theme";
import type { ComputedStyle } from "./docstyle";

export interface InlineHandlers {
  onLink?: (url: string) => void;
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
): ReturnType<typeof Text>[] {
  const out: ReturnType<typeof Text>[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text": {
        if (node.highlight || node.style.backgroundColor) {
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
        const children = renderInline(node.children, palette, handlers);
        if (href) {
          out.push(
            <Text
              style={style}
              onPress={() => handlers.onLink?.(href)}
            >
              {children}
            </Text>,
          );
        } else if (node.highlight || node.style.backgroundColor || node.style.paddingLeft || node.style.borderRadius > 0) {
          out.push(<Text style={style}>{children}</Text>);
        } else {
          out.push(<Text style={style}>{children}</Text>);
        }
        break;
      }
      case "image":
        out.push(
          <Image
            src={node.src}
            style={{
              width: node.width,
              height: node.height,
              verticalAlign: node.style.verticalAlign === "middle" ? "middle" : "baseline",
            }}
            onPress={
              handlers.onImage
                ? () => handlers.onImage?.({ src: node.src, alt: node.alt })
                : undefined
            }
          />,
        );
        break;
      case "ruby": {
        const base = renderInline(node.base, palette, handlers);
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

/** The offscreen measuring pass for one text block. */
export function MeasureFlowText(props: {
  version: number | string;
  request: MeasureRequest;
  palette: Palette;
  onMeasure: (version: number | string, id: string, measure: TextMeasure) => void;
}) {
  const request = props.request;
  const lineHeight =
    typeof request.textStyle.lineHeight === "number" && request.textStyle.lineHeight > 0
      ? request.textStyle.lineHeight
      : (typeof request.textStyle.fontSize === "number" ? request.textStyle.fontSize : 16) * 1.4;
  let reported: TextLayoutLine[] = [];
  let sawLines = false;
  let sawHeight = false;
  let measuredHeight = 0;
  let emitted = false;
  const emit = () => {
    if (emitted || !sawLines || !sawHeight) return;
    emitted = true;
    let lines = reported;
    const expected = Math.max(1, Math.round(measuredHeight / Math.max(1, lineHeight)));
    if (lines.length <= 1 && expected > 1) {
      lines = synthesizeLines(request.plain, request.width, lineHeight, expected);
    }
    const measured: TextMeasure = {
      lines: lines.map((line, index) => {
        const bounds = line.bounds;
        const x = bounds?.origin?.x ?? 0;
        const y = bounds?.origin?.y ?? index * lineHeight;
        const height = bounds?.size?.height ?? lineHeight;
        const width = bounds?.size?.width ?? request.width;
        return {
          text: line.text,
          x,
          y,
          width,
          height: height > 0 ? height : lineHeight,
          ascender: line.ascender,
          descender: line.descender,
        };
      }),
      height: measuredHeight > 0 ? measuredHeight : Math.max(lineHeight, reported.length * lineHeight),
    };
    props.onMeasure(props.version, request.id, measured);
  };
  return (
    <View style={{ width: request.width }}>
      <Text
        class="w-full"
        style={request.textStyle}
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
        {renderInline(request.nodes, props.palette, {})}
      </Text>
    </View>
  );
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
    return (
      <Image
        src={image.src}
        accessibilityLabel={image.alt || undefined}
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
          props.handlers.onImage
            ? () => props.handlers.onImage?.({ src: image.src, alt: image.alt })
            : undefined
        }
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

/** Visible primitives intersecting a flow window. */
export function primitivesInWindow(
  layout: FlowLayout,
  top: number,
  height: number,
): LayoutPrimitive[] {
  const bottom = top + height;
  return layout.primitives.filter((item) => {
    const y = item.kind === "text" ? item.y : item.y;
    const h = item.kind === "text" ? Math.max(1, item.height) : item.height;
    return y + h >= top - 1 && y <= bottom + 1;
  });
}

/**
 * Renders a window of a laid out chapter. `offset` is the flow y shown at
 * the top of the view. In scroll mode offset is 0 and the View is tall as the
 * chapter; in paged mode it is the page's start and the view clips its height.
 */
export function FlowLayer(props: {
  layout: FlowLayout;
  offset: number;
  height: number;
  clip: boolean;
  palette: Palette;
  handlers: InlineHandlers;
}) {
  const items = primitivesInWindow(props.layout, props.offset, props.height);
  return (
    <View
      style={{
        position: "relative",
        width: props.layout.width,
        height: props.height,
        overflow: props.clip ? "hidden" : "visible",
      }}
    >
      <Each of={items} key={(item) => `${item.kind}:${item.kind === "text" ? item.id : item.kind === "image" ? item.id : `${Math.round(item.x)}:${Math.round(item.y)}:${Math.round(item.height)}:${indexKey(item)}`}`}>
        {(item) => (
          <PrimitiveView
            primitive={item()}
            offset={props.offset}
            palette={props.palette}
            handlers={props.handlers}
          />
        )}
      </Each>
    </View>
  );
}

function indexKey(item: LayoutPrimitive): string {
  if (item.kind === "box") return item.style.display + Math.round(item.width);
  return item.kind;
}

/** Full chapter flow for seamless scrolling. */
export function FlowScrollView(props: {
  layout: FlowLayout;
  palette: Palette;
  handlers: InlineHandlers;
}) {
  return (
    <View style={{ position: "relative", width: props.layout.width, height: props.layout.height }}>
      <Each of={props.layout.primitives} key={(item, index) => `${index}:${item.kind}:${item.kind === "text" || item.kind === "image" ? item.id : `${Math.round(item.x)}:${Math.round(item.y)}`}`}>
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
