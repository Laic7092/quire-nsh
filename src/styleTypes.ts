// Shared computed-style shape for the native layout pipeline and renderer.

/** A resolved length: points plus a fraction (0..1) of the containing width. */
export interface Length {
  px: number;
  pct: number;
}

export type LengthOrAuto = Length | "auto";

export interface ComputedStyle {
  display:
    | "block"
    | "inline"
    | "inline-block"
    | "list-item"
    | "table"
    | "table-row-group"
    | "table-header-group"
    | "table-footer-group"
    | "table-row"
    | "table-cell"
    | "table-caption"
    | "none";
  visibility: "visible" | "hidden";
  position: "static" | "relative" | "absolute" | "fixed";
  float: "none" | "left" | "right";
  clear: "none" | "left" | "right" | "both";
  color: string;
  backgroundColor: string | null;
  /** Effective background behind this element, for colour contrast checks. */
  backdrop: string;
  backgroundImage: string | null;
  opacity: number;
  fontSize: number;
  lineHeight: number;
  /** Unitless CSS line-height inherited as a ratio; undefined for px lengths. */
  lineHeightRatio?: number;
  fontWeight: number;
  fontStyle: "normal" | "italic";
  fontFamily: string;
  fontVariant: string;
  fontFeatureSettings: string;
  letterSpacing: number;
  wordSpacing: number;
  textAlign: "left" | "center" | "right" | "justify" | "start" | "end";
  textIndent: Length;
  textTransform: "none" | "uppercase" | "lowercase" | "capitalize";
  whiteSpace: "normal" | "pre" | "pre-wrap" | "pre-line" | "nowrap";
  textDecorationLine: string;
  textDecorationColor: string | null;
  textDecorationStyle: "solid" | "double" | "dotted" | "dashed" | "wavy";
  textDecorationThickness: number | "auto" | "from-font";
  textUnderlineOffset: number | "auto";
  textShadow: string | null;
  verticalAlign: "baseline" | "super" | "sub" | "text-top" | "text-bottom" | "middle" | number;
  marginTop: Length;
  marginRight: Length;
  marginBottom: Length;
  marginLeft: Length;
  marginTopAuto: boolean;
  marginRightAuto: boolean;
  marginBottomAuto: boolean;
  marginLeftAuto: boolean;
  paddingTop: Length;
  paddingRight: Length;
  paddingBottom: Length;
  paddingLeft: Length;
  borderTopWidth: number;
  borderRightWidth: number;
  borderBottomWidth: number;
  borderLeftWidth: number;
  borderTopStyle: string;
  borderRightStyle: string;
  borderBottomStyle: string;
  borderLeftStyle: string;
  borderTopColor: string | null;
  borderRightColor: string | null;
  borderBottomColor: string | null;
  borderLeftColor: string | null;
  borderRadius: number;
  width: Length | undefined;
  height: Length | undefined;
  minWidth: Length | undefined;
  maxWidth: Length | undefined;
  minHeight: Length | undefined;
  maxHeight: Length | undefined;
  boxSizing: "content-box" | "border-box";
  listStyleType: string;
  listStylePosition: "outside" | "inside";
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  orphans: number;
  widows: number;
  overflow: "visible" | "hidden";
  /** Text of a generated ::before / ::after box. */
  content?: string;
  direction: "ltr" | "rtl";
  quotes: string;
  hyphens: string;
}

