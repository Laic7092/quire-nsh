use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;

use crate::split::ArenaNode;

#[derive(Clone, Copy, Default)]
pub(super) struct Len {
    pub(super) px: f64,
    pub(super) pct: f64,
}

impl Len {
    pub(super) fn px(value: f64) -> Self {
        Len { px: value, pct: 0.0 }
    }
    pub(super) fn resolve(self, base: f64) -> f64 {
        self.px + self.pct * base
    }
}

#[derive(Clone)]
pub(super) struct Style {
    pub(super) display: String,
    pub(super) visibility: String,
    pub(super) position: String,
    pub(super) float: String,
    pub(super) color: String,
    pub(super) background_color: Option<String>,
    pub(super) opacity: f64,
    pub(super) font_size: f64,
    pub(super) line_height: f64,
    pub(super) font_weight: u32,
    pub(super) font_style: String,
    pub(super) font_family: String,
    pub(super) font_variant: String,
    pub(super) font_feature_settings: String,
    pub(super) letter_spacing: f64,
    pub(super) text_align: String,
    pub(super) text_indent: Len,
    pub(super) text_transform: String,
    pub(super) white_space: String,
    pub(super) text_decoration_line: String,
    pub(super) text_decoration_color: Option<String>,
    pub(super) text_decoration_style: String,
    pub(super) text_decoration_thickness: String,
    pub(super) text_underline_offset: String,
    pub(super) text_shadow: Option<String>,
    pub(super) vertical_align: String,
    pub(super) margin_top: Len,
    pub(super) margin_right: Len,
    pub(super) margin_bottom: Len,
    pub(super) margin_left: Len,
    pub(super) margin_top_auto: bool,
    pub(super) margin_right_auto: bool,
    pub(super) margin_bottom_auto: bool,
    pub(super) margin_left_auto: bool,
    pub(super) padding_top: Len,
    pub(super) padding_right: Len,
    pub(super) padding_bottom: Len,
    pub(super) padding_left: Len,
    pub(super) border_top_width: f64,
    pub(super) border_right_width: f64,
    pub(super) border_bottom_width: f64,
    pub(super) border_left_width: f64,
    pub(super) border_top_style: String,
    pub(super) border_right_style: String,
    pub(super) border_bottom_style: String,
    pub(super) border_left_style: String,
    pub(super) border_top_color: Option<String>,
    pub(super) border_right_color: Option<String>,
    pub(super) border_bottom_color: Option<String>,
    pub(super) border_left_color: Option<String>,
    pub(super) border_radius: f64,
    pub(super) width: Option<Len>,
    pub(super) height: Option<Len>,
    pub(super) min_width: Option<Len>,
    pub(super) max_width: Option<Len>,
    pub(super) min_height: Option<Len>,
    pub(super) max_height: Option<Len>,
    pub(super) box_sizing: String,
    pub(super) list_style_type: String,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) break_inside: String,
    pub(super) orphans: u32,
    pub(super) widows: u32,
    pub(super) overflow: String,
    pub(super) content: Option<String>,
    pub(super) json_cache: OnceLock<String>,
}

#[derive(Clone)]
pub(super) struct Settings {
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) paginate: bool,
    pub(super) font_size: f64,
    pub(super) line_height: f64,
    pub(super) paragraph_spacing: f64,
    pub(super) font_family: String,
    pub(super) image_sizes: HashMap<String, (f64, f64)>,
}

pub(super) fn get_attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

pub(super) fn parse_settings(options: &Value) -> Option<Settings> {
    let num = |name: &str| options.get(name).and_then(Value::as_f64);
    let width = num("width")?;
    let height = num("height")?;
    let font_size = num("fontSize")?;
    let line_height = num("lineHeight")?;
    if !(width > 0.0 && height > 0.0 && font_size > 0.0 && line_height > 0.0) {
        return None;
    }
    let mut image_sizes = HashMap::new();
    if let Some(Value::Object(map)) = options.get("imageSizes") {
        for (key, value) in map {
            let w = value.get("width").and_then(Value::as_f64).unwrap_or(0.0);
            let h = value.get("height").and_then(Value::as_f64).unwrap_or(0.0);
            if w > 0.0 && h > 0.0 {
                image_sizes.insert(key.clone(), (w, h));
            }
        }
    }
    Some(Settings {
        width,
        height,
        paginate: options
            .get("paginate")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        font_size,
        line_height,
        paragraph_spacing: num("paragraphSpacing").unwrap_or(0.0),
        font_family: options
            .get("fontFamily")
            .and_then(Value::as_str)
            .unwrap_or("book")
            .to_string(),
        image_sizes,
    })
}

pub(super) fn base_style(settings: &Settings) -> Style {
    Style {
        display: "block".to_string(),
        visibility: "visible".to_string(),
        position: "static".to_string(),
        float: "none".to_string(),
        color: "quire:foreground".to_string(),
        background_color: None,
        opacity: 1.0,
        font_size: settings.font_size,
        line_height: (settings.font_size * settings.line_height).round().max(1.0),
        font_weight: 400,
        font_style: "normal".to_string(),
        font_family: String::new(),
        font_variant: String::new(),
        font_feature_settings: String::new(),
        letter_spacing: 0.0,
        text_align: "start".to_string(),
        text_indent: Len::default(),
        text_transform: "none".to_string(),
        white_space: "normal".to_string(),
        text_decoration_line: "none".to_string(),
        text_decoration_color: None,
        text_decoration_style: "solid".to_string(),
        text_decoration_thickness: "auto".to_string(),
        text_underline_offset: "auto".to_string(),
        text_shadow: None,
        vertical_align: "baseline".to_string(),
        margin_top: Len::default(),
        margin_right: Len::default(),
        margin_bottom: Len::default(),
        margin_left: Len::default(),
        margin_top_auto: false,
        margin_right_auto: false,
        margin_bottom_auto: false,
        margin_left_auto: false,
        padding_top: Len::default(),
        padding_right: Len::default(),
        padding_bottom: Len::default(),
        padding_left: Len::default(),
        border_top_width: 0.0,
        border_right_width: 0.0,
        border_bottom_width: 0.0,
        border_left_width: 0.0,
        border_top_style: "none".to_string(),
        border_right_style: "none".to_string(),
        border_bottom_style: "none".to_string(),
        border_left_style: "none".to_string(),
        border_top_color: None,
        border_right_color: None,
        border_bottom_color: None,
        border_left_color: None,
        border_radius: 0.0,
        width: None,
        height: None,
        min_width: None,
        max_width: None,
        min_height: None,
        max_height: None,
        box_sizing: "content-box".to_string(),
        list_style_type: "disc".to_string(),
        break_before: "auto".to_string(),
        break_after: "auto".to_string(),
        break_inside: "auto".to_string(),
        orphans: 1,
        widows: 1,
        overflow: "visible".to_string(),
        content: None,
        json_cache: OnceLock::new(),
    }
}

pub(super) fn inherit_style(parent: &Style, _settings: &Settings) -> Style {
    Style {
        display: "inline".to_string(),
        visibility: parent.visibility.clone(),
        position: "static".to_string(),
        float: "none".to_string(),
        color: parent.color.clone(),
        background_color: None,
        opacity: 1.0,
        font_size: parent.font_size,
        line_height: parent.line_height,
        font_weight: parent.font_weight,
        font_style: parent.font_style.clone(),
        font_family: parent.font_family.clone(),
        font_variant: parent.font_variant.clone(),
        font_feature_settings: parent.font_feature_settings.clone(),
        letter_spacing: parent.letter_spacing,
        text_align: parent.text_align.clone(),
        text_indent: parent.text_indent,
        text_transform: parent.text_transform.clone(),
        white_space: parent.white_space.clone(),
        text_decoration_line: parent.text_decoration_line.clone(),
        text_decoration_color: parent.text_decoration_color.clone(),
        text_decoration_style: parent.text_decoration_style.clone(),
        text_decoration_thickness: parent.text_decoration_thickness.clone(),
        text_underline_offset: parent.text_underline_offset.clone(),
        text_shadow: parent.text_shadow.clone(),
        vertical_align: "baseline".to_string(),
        margin_top: Len::default(),
        margin_right: Len::default(),
        margin_bottom: Len::default(),
        margin_left: Len::default(),
        margin_top_auto: false,
        margin_right_auto: false,
        margin_bottom_auto: false,
        margin_left_auto: false,
        padding_top: Len::default(),
        padding_right: Len::default(),
        padding_bottom: Len::default(),
        padding_left: Len::default(),
        border_top_width: 0.0,
        border_right_width: 0.0,
        border_bottom_width: 0.0,
        border_left_width: 0.0,
        border_top_style: "none".to_string(),
        border_right_style: "none".to_string(),
        border_bottom_style: "none".to_string(),
        border_left_style: "none".to_string(),
        border_top_color: None,
        border_right_color: None,
        border_bottom_color: None,
        border_left_color: None,
        border_radius: 0.0,
        width: None,
        height: None,
        min_width: None,
        max_width: None,
        min_height: None,
        max_height: None,
        box_sizing: "content-box".to_string(),
        list_style_type: parent.list_style_type.clone(),
        break_before: "auto".to_string(),
        break_after: "auto".to_string(),
        break_inside: "auto".to_string(),
        orphans: parent.orphans,
        widows: parent.widows,
        overflow: "visible".to_string(),
        content: None,
        json_cache: OnceLock::new(),
    }
}
pub(super) fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "html" | "body" | "div" | "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
            | "blockquote" | "pre" | "ul" | "ol" | "li" | "dl" | "dt" | "dd" | "figure"
            | "figcaption" | "section" | "article" | "aside" | "header" | "footer" | "main"
            | "nav" | "address" | "fieldset" | "form" | "hr" | "table" | "thead" | "tbody"
            | "tfoot" | "tr" | "td" | "th" | "caption" | "details" | "summary" | "center"
    )
}

pub(super) fn ua_defaults(node: &ArenaNode, parent: &Style, settings: &Settings) -> Style {
    let mut style = inherit_style(parent, settings);
    let tag = node.tag.as_str();
    let display = match tag {
        "li" => "list-item",
        "table" => "table",
        "thead" => "table-header-group",
        "tbody" => "table-row-group",
        "tfoot" => "table-footer-group",
        "tr" => "table-row",
        "td" | "th" => "table-cell",
        "caption" => "table-caption",
        "img" | "svg" | "input" => "inline-block",
        "html" | "body" | "div" | "section" | "article" | "aside" | "header" | "footer"
        | "main" | "nav" | "address" | "fieldset" | "form" | "figure" | "figcaption"
        | "blockquote" | "pre" | "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "ul"
        | "ol" | "dl" | "dt" | "dd" | "hr" | "details" | "summary" | "center" => "block",
        _ => {
            if is_block_tag(tag) {
                "block"
            } else {
                "inline"
            }
        }
    };
    style.display = display.to_string();
    let em_base = style.font_size;
    let em = move |n: f64| Len::px(em_base * n);
    match tag {
        "strong" | "b" => {
            if style.font_weight < 600 {
                style.font_weight = 700;
            }
        }
        "em" | "i" | "cite" | "var" | "dfn" => style.font_style = "italic".to_string(),
        "u" | "ins" => style.text_decoration_line = "underline".to_string(),
        "s" | "strike" | "del" => style.text_decoration_line = "line-through".to_string(),
        "sup" => {
            style.vertical_align = "super".to_string();
            style.font_size = (style.font_size * 0.75).max(1.0);
        }
        "sub" => {
            style.vertical_align = "sub".to_string();
            style.font_size = (style.font_size * 0.75).max(1.0);
        }
        "small" => style.font_size = (style.font_size * 0.85).max(1.0),
        "big" => style.font_size *= 1.15,
        "mark" => {
            style.background_color = Some("#fde68a".to_string());
            style.color = "#111111".to_string();
        }
        "a" => {
            if get_attr(&node.attrs, "href").is_some() {
                style.color = "quire:accent".to_string();
                style.text_decoration_line = "underline".to_string();
            }
        }
        "code" | "kbd" | "samp" | "tt" => style.font_family = "monospace".to_string(),
        "pre" => {
            style.font_family = "monospace".to_string();
            style.white_space = "pre-wrap".to_string();
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "center" => style.text_align = "center".to_string(),
        "h1" => {
            style.font_weight = 700;
            style.font_size *= 2.0;
            style.margin_top = em(0.67);
            style.margin_bottom = em(0.67);
        }
        "h2" => {
            style.font_weight = 700;
            style.font_size *= 1.5;
            style.margin_top = em(0.83);
            style.margin_bottom = em(0.83);
        }
        "h3" => {
            style.font_weight = 700;
            style.font_size *= 1.17;
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "h4" => {
            style.font_weight = 700;
            style.margin_top = em(1.33);
            style.margin_bottom = em(1.33);
        }
        "h5" => {
            style.font_weight = 700;
            style.font_size *= 0.83;
            style.margin_top = em(1.67);
            style.margin_bottom = em(1.67);
        }
        "h6" => {
            style.font_weight = 700;
            style.font_size *= 0.67;
            style.margin_top = em(2.33);
            style.margin_bottom = em(2.33);
        }
        "p" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "blockquote" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
            style.margin_left = em(2.5);
            style.margin_right = em(2.5);
        }
        "ul" | "ol" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
            style.padding_left = em(2.5);
            style.list_style_type = if tag == "ol" { "decimal" } else { "disc" }.to_string();
        }
        "menu" => style.list_style_type = "disc".to_string(),
        "dl" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "dd" => style.margin_left = em(2.5),
        "hr" => {
            style.margin_top = em(0.5);
            style.margin_bottom = em(0.5);
            style.border_top_width = 1.0;
            style.border_top_style = "solid".to_string();
            style.border_top_color = Some("currentcolor".to_string());
        }
        "table" => {
            style.margin_top = em(0.5);
            style.margin_bottom = em(0.5);
        }
        "caption" => {
            style.text_align = "center".to_string();
            style.margin_bottom = em(0.3);
        }
        "td" | "th" => {
            style.padding_top = Len::px(1.0);
            style.padding_bottom = Len::px(1.0);
            style.padding_left = Len::px(2.0);
            style.padding_right = Len::px(2.0);
            if tag == "th" {
                style.font_weight = 700;
                style.text_align = "center".to_string();
            }
        }
        _ => {}
    }
    if get_attr(&node.attrs, "hidden").is_some() {
        style.display = "none".to_string();
    }
    if let Some(align) = get_attr(&node.attrs, "align") {
        let lower = align.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "center" | "right" | "left" | "justify") {
            style.text_align = lower;
        }
    }
    if let Some(bg) = get_attr(&node.attrs, "bgcolor") {
        style.background_color = Some(bg.to_string());
    }
    if let Some(color) = get_attr(&node.attrs, "color") {
        style.color = color.to_string();
    }
    style
}
