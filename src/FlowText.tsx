// Native rendering of our own flow layout: inline HTML becomes native
// `<Text>` spans, measured blocks render as `<Text>` fragments, and blocks we
// keep on `TextView` (tables, formulas, images, details) render natively as
// atomic blocks.

import { Text, View, type TextStyle } from "nsh";
import {
  Link,
  TextView,
  type TextViewInline,
  type TextViewStyles,
} from "nsh/base";
import type { PageFragment } from "./layout";
import type { FlowBlock, MeasuredBlock } from "./flow";
import { fragmentContent } from "./flow";
import type { Palette } from "./theme";

/** Renders rich inline content as native `<Text>` spans and `<Link>`s. */
export function renderInline(
  nodes: readonly TextViewInline[],
  palette: Palette,
  onLink: (url: string) => void,
): ReturnType<typeof Text> {
  const out: ReturnType<typeof Text>[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out.push(node.text);
        break;
      case "strong":
        out.push(
          <Text style={{ fontWeight: "bold" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "emphasis":
        out.push(
          <Text style={{ fontStyle: "italic" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "strikethrough":
        out.push(
          <Text style={{ textDecorationLine: "line-through" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "underline":
        out.push(
          <Text style={{ textDecorationLine: "underline" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "superscript":
        out.push(
          <Text style={{ fontSize: "0.75em" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "subscript":
        out.push(
          <Text style={{ fontSize: "0.75em" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "small":
        out.push(
          <Text style={{ fontSize: "0.85em" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "highlight":
        out.push(
          <Text style={{ backgroundColor: node.color ?? "#fde68a" }}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "textStyle":
        out.push(
          <Text style={node.color ? { color: node.color } : undefined}>
            {renderInline(node.content, palette, onLink)}
          </Text>,
        );
        break;
      case "code":
        out.push(
          <Text style={{ fontFamily: "monospace" }}>{node.code}</Text>,
        );
        break;
      case "keyboard":
        out.push(
          <Text style={{ fontFamily: "monospace" }}>{node.text}</Text>,
        );
        break;
      case "link":
        out.push(
          <Link
            href={node.url}
            openWith="app"
            onOpen={(event) => onLink(event.href)}
          >
            <Text style={{ color: palette.accent, textDecorationLine: "underline" }}>
              {renderInline(node.content, palette, onLink)}
            </Text>
          </Link>,
        );
        break;
      default:
        // Unsupported inline nodes make their whole block atomic, so this
        // path only exists for defensiveness.
        out.push(plainFallback(node));
        break;
    }
  }
  return out;
}

function plainFallback(node: TextViewInline): string {
  if ("content" in node && node.content) return "";
  if (node.type === "math") return node.tex;
  if (node.type === "image") return node.alt ?? "";
  if (node.type === "footnoteReference") return `[${node.index}]`;
  if (node.type === "custom") return node.text ?? "";
  if (node.type === "break") return "\n";
  return "";
}

/**
 * The offscreen measuring item: one `<Text>` with the exact block width and
 * styles, reporting its native line boxes (or one `TextView` for an atomic
 * block, reporting its height).
 */
export function MeasureFlowBlock(props: {
  version: number;
  block: FlowBlock;
  textWidth: number;
  palette: Palette;
  styles: TextViewStyles;
  onMeasure: (
    version: number,
    id: string,
    result: { kind: "text"; lines: string[] } | { kind: "atomic"; height: number },
  ) => void;
}) {
  const block = props.block;
  const contentWidth = Math.max(1, props.textWidth - block.indent);

  if (block.role === "atomic" && block.atomic) {
    return (
      <View style={{ width: contentWidth }}>
        <TextView
          class="w-full"
          document={{ blocks: [block.atomic] }}
          styles={props.styles}
          onLayout={(event) =>
            props.onMeasure(props.version, block.id, {
              kind: "atomic",
              height: event.bounds.size.height,
            })
          }
        />
      </View>
    );
  }

  const style: TextStyle = {
    ...block.style,
    textIndent: block.firstIndent,
  };
  // Some hosts (the headless test engine, for one) report only one line in
  // `onTextLayout` even though the laid-out height holds several. Combine
  // both events: if the line list disagrees with the real height, rebuild
  // approximate line boundaries from the known line count.
  let reportedLines: string[] = [];
  let sawLines = false;
  let sawHeight = false;
  let height = 0;
  let emitted = false;
  const emit = () => {
    if (emitted || !sawLines || !sawHeight) return;
    emitted = true;
    let lines = reportedLines;
    const lineCount = Math.max(1, Math.round(height / Math.max(1, block.lineHeight)));
    if (lines.length === 0) {
      lines = [block.plain];
    } else if (lines.length <= 1 && lineCount > 1) {
      lines = synthesizeLines(block.plain, contentWidth, block.firstIndent, lineCount);
    }
    props.onMeasure(props.version, block.id, { kind: "text", lines });
  };
  return (
    <View style={{ width: contentWidth }}>
      <Text
        class="w-full"
        style={style}
        onLayout={(event) => {
          if (event.bounds.size.height <= 0) return;
          height = event.bounds.size.height;
          sawHeight = true;
          emit();
        }}
        onTextLayout={(event) => {
          reportedLines = event.lines.map((line) => line.text);
          sawLines = true;
          emit();
        }}
      >
        {renderInline(block.content, props.palette, () => {})}
      </Text>
    </View>
  );
}

/** Splits plain text into `lineCount` approximate lines for hosts without
 * per-line `onTextLayout` data, weighting the first line by its indent. */
function synthesizeLines(
  plain: string,
  contentWidth: number,
  firstIndent: number,
  lineCount: number,
): string[] {
  const count = Math.max(1, Math.min(lineCount, Math.max(1, plain.length)));
  if (plain.length === 0) return [""];
  const firstWidth = Math.max(1, contentWidth - firstIndent);
  const lines: string[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    const available = index === 0 ? firstWidth : contentWidth;
    const remainingLines = count - index;
    let take: number;
    if (index === count - 1) {
      take = plain.length - cursor;
    } else {
      const remainingWidth = available + (remainingLines - 1) * contentWidth;
      take = Math.round(((plain.length - cursor) * available) / Math.max(1, remainingWidth));
      const maxTake = plain.length - cursor - (remainingLines - 1);
      take = Math.max(0, Math.min(maxTake, take));
      if (take === 0 && maxTake > 0) take = 1;
    }
    lines.push(plain.slice(cursor, cursor + take));
    cursor += take;
  }
  if (cursor < plain.length) lines[lines.length - 1] += plain.slice(cursor);
  return lines;
}

/** One page fragment: native `<Text>` lines cut at measured line boundaries. */
export function FlowFragmentView(props: {
  fragment: PageFragment;
  block: FlowBlock;
  measured: MeasuredBlock;
  textWidth: number;
  palette: Palette;
  styles: TextViewStyles;
  onLink: (url: string) => void;
  onImage: (image: { src: string; alt?: string }) => void;
}) {
  const { fragment, block, measured } = props;
  const textWidth = Math.max(1, props.textWidth);
  const contentWidth = Math.max(1, textWidth - block.indent);
  const showMarker = !!block.marker && fragment.startLine === 0;
  const fontSize = typeof block.style.fontSize === "number" ? block.style.fontSize : 17;
  const markerWidth = block.markerWidth ?? Math.round(fontSize * 1.6);
  const marker = showMarker ? (
    <View
      style={{
        position: "absolute",
        left: Math.max(0, block.indent - markerWidth),
        top: 0,
        width: markerWidth,
        alignItems: "flex-end",
      }}
    >
      <Text
        style={{
          fontSize,
          lineHeight: block.lineHeight,
          color: props.palette.muted,
          marginRight: Math.round(fontSize * 0.35),
        }}
      >
        {block.marker}
      </Text>
    </View>
  ) : null;
  const quoteRule = block.quote ? (
    <View
      style={{
        position: "absolute",
        left: Math.max(0, block.indent - Math.round(fontSize * 0.7)),
        top: 0,
        bottom: 0,
        width: 2,
        backgroundColor: props.palette.border,
      }}
    />
  ) : null;

  if (block.role === "atomic" && block.atomic) {
    return (
      <View
        style={{
          width: textWidth,
          position: "relative",
          marginTop: fragment.gapBefore,
        }}
      >
        {quoteRule}
        {marker}
        <View style={{ marginLeft: block.indent, width: contentWidth }}>
          <TextView
            class="w-full"
            document={{ blocks: [block.atomic] }}
            selectable
            links="open"
            styles={props.styles}
            onLinkPress={(event) => props.onLink(event.url)}
            onImagePress={(event) => props.onImage(event.image)}
          />
        </View>
      </View>
    );
  }

  const style: TextStyle = {
    ...block.style,
    color:
      block.role === "quote" || block.role === "footnote"
        ? props.palette.muted
        : props.palette.foreground,
    textIndent: fragment.startLine === 0 ? block.firstIndent : 0,
    marginLeft: block.indent,
    width: contentWidth,
  };
  const content = fragmentContent(
    block,
    measured,
    fragment.startLine,
    fragment.endLine,
  );

  // The common paragraph fragment is just one native Text node (no wrapper
  // Views); wrappers stay only when a marker or quote rule needs positioning.
  if (!showMarker && !block.quote) {
    return (
      <Text style={{ ...style, marginTop: fragment.gapBefore }}>
        {renderInline(content, props.palette, props.onLink)}
      </Text>
    );
  }

  return (
    <View
      style={{
        width: textWidth,
        position: "relative",
        marginTop: fragment.gapBefore,
      }}
    >
      {quoteRule}
      {marker}
      <Text style={style}>
        {renderInline(content, props.palette, props.onLink)}
      </Text>
    </View>
  );
}
