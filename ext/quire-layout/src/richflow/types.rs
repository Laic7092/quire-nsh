use super::style::Style;

#[derive(Clone, PartialEq)]
pub enum InlineOut {
    Text {
        text: String,
        style: usize,
        highlight: Option<String>,
    },
    Group {
        style: usize,
        href: Option<String>,
        highlight: Option<String>,
        children: Vec<InlineOut>,
    },
    Br {
        style: usize,
    },
    Image {
        src: String,
        alt: String,
        width: f64,
        height: f64,
        style: usize,
    },
    Ruby {
        base: Vec<InlineOut>,
        rt: String,
        style: usize,
    },
}
#[derive(PartialEq)]
pub struct MarkerOut {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub text: String,
    pub style: usize,
}

#[derive(PartialEq)]
pub struct BlockOut {
    pub id: String,
    pub tag: String,
    pub style: usize,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub line_height: f64,
    pub lines: Vec<LineOut>,
    pub plain: String,
    pub nodes: Vec<InlineOut>,
    pub marker: Option<MarkerOut>,
    pub hidden: bool,
    pub keep_with_next: bool,
    pub break_before: String,
    pub break_after: String,
    pub break_inside: String,
    pub orphans: u32,
    pub widows: u32,
}

#[derive(Clone)]
#[derive(PartialEq)]
pub struct LineOut {
    pub y: f64,
    pub height: f64,
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(PartialEq)]
pub struct BoxOut {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub style: usize,
    pub hidden: bool,
}

#[derive(PartialEq)]
pub struct ImageOut {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub src: String,
    pub alt: String,
    pub href: Option<String>,
    pub style: usize,
    pub hidden: bool,
}

#[derive(PartialEq)]
pub struct Unit {
    pub line: bool,
    pub y: f64,
    pub height: f64,
    pub block: usize,
    pub line_index: usize,
    pub line_count: usize,
    pub char_start: usize,
    pub char_end: usize,
    pub break_before: String,
    pub break_after: String,
    pub keep_with_next: bool,
    pub orphans: u32,
    pub widows: u32,
    pub avoid_group: Option<usize>,
}

#[derive(Clone)]
#[derive(Default)]
pub struct RequestOut {
    pub id: String,
    pub width: f64,
    pub style: usize,
    pub plain: String,
    pub nodes: Vec<InlineOut>,
}
pub struct Cursor {
    pub y: f64,
    pub prev_margin_bottom: f64,
}

pub struct Metrics {
    pub margin_top: f64,
    pub margin_right: f64,
    pub margin_bottom: f64,
    pub margin_left: f64,
    pub margin_left_auto: bool,
    pub margin_right_auto: bool,
    pub padding_top: f64,
    pub padding_right: f64,
    pub padding_bottom: f64,
    pub padding_left: f64,
    pub border_top: f64,
    pub border_right: f64,
    pub border_bottom: f64,
    pub border_left: f64,
    pub width: f64,
    pub content_width: f64,
}

#[derive(PartialEq)]
pub struct FragmentOut {
    pub block: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub start: usize,
    pub end: usize,
    pub line_y: f64,
}

#[derive(PartialEq)]
pub struct PageOut {
    pub start: f64,
    pub end: f64,
    pub height: f64,
    pub fragments: Vec<FragmentOut>,
}

#[derive(PartialEq)]
pub struct LayoutOutput {
    pub width: f64,
    pub height: f64,
    pub styles: Vec<Style>,
    pub blocks: Vec<BlockOut>,
    pub boxes: Vec<BoxOut>,
    pub images: Vec<ImageOut>,
    pub anchors: Vec<(String, f64)>,
    pub pages: Vec<PageOut>,
    pub paginate: bool,
}

impl Default for LayoutOutput {
    fn default() -> Self {
        Self {
            width: 1.0,
            height: 1.0,
            styles: Vec::new(),
            blocks: Vec::new(),
            boxes: Vec::new(),
            images: Vec::new(),
            anchors: Vec::new(),
            pages: Vec::new(),
            paginate: false,
        }
    }
}

pub struct MeasureOutput {
    pub rich: bool,
    pub width: f64,
    pub height: f64,
    pub styles: Vec<Style>,
    pub requests: Vec<RequestOut>,
}
