#[derive(Clone)]
pub(super) enum InlineOut {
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
pub(super) struct MarkerOut {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) width: f64,
    pub(super) text: String,
    pub(super) style: usize,
}

pub(super) struct BlockOut {
    pub(super) id: String,
    pub(super) tag: String,
    pub(super) style: usize,
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) line_height: f64,
    pub(super) lines: Vec<LineOut>,
    pub(super) plain: String,
    pub(super) nodes: Vec<InlineOut>,
    pub(super) marker: Option<MarkerOut>,
    pub(super) hidden: bool,
    pub(super) keep_with_next: bool,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) break_inside: String,
    pub(super) orphans: u32,
    pub(super) widows: u32,
}

#[derive(Clone)]
pub(super) struct LineOut {
    pub(super) y: f64,
    pub(super) height: f64,
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) text: String,
}

pub(super) struct BoxOut {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) style: usize,
    pub(super) hidden: bool,
}

pub(super) struct ImageOut {
    pub(super) id: String,
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) src: String,
    pub(super) alt: String,
    pub(super) href: Option<String>,
    pub(super) style: usize,
    pub(super) hidden: bool,
}

pub(super) struct Unit {
    pub(super) line: bool,
    pub(super) y: f64,
    pub(super) height: f64,
    pub(super) block: usize,
    pub(super) line_index: usize,
    pub(super) line_count: usize,
    pub(super) char_start: usize,
    pub(super) char_end: usize,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) keep_with_next: bool,
    pub(super) orphans: u32,
    pub(super) widows: u32,
    pub(super) avoid_group: Option<usize>,
}

#[derive(Clone)]
pub(super) struct RequestOut {
    pub(super) id: String,
    pub(super) width: f64,
    pub(super) style: usize,
    pub(super) plain: String,
    pub(super) nodes: Vec<InlineOut>,
}
pub(super) struct Cursor {
    pub(super) y: f64,
    pub(super) prev_margin_bottom: f64,
}

pub(super) struct Metrics {
    pub(super) margin_top: f64,
    pub(super) margin_right: f64,
    pub(super) margin_bottom: f64,
    pub(super) margin_left: f64,
    pub(super) margin_left_auto: bool,
    pub(super) margin_right_auto: bool,
    pub(super) padding_top: f64,
    pub(super) padding_right: f64,
    pub(super) padding_bottom: f64,
    pub(super) padding_left: f64,
    pub(super) border_top: f64,
    pub(super) border_right: f64,
    pub(super) border_bottom: f64,
    pub(super) border_left: f64,
    pub(super) width: f64,
    pub(super) content_width: f64,
}

pub(super) struct FragmentOut {
    pub(super) block: usize,
    pub(super) start_line: usize,
    pub(super) end_line: usize,
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) line_y: f64,
}

pub(super) struct PageOut {
    pub(super) start: f64,
    pub(super) end: f64,
    pub(super) height: f64,
    pub(super) fragments: Vec<FragmentOut>,
}
