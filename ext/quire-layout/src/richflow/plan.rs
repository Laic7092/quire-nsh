use super::style::Style;
use super::types::InlineOut;

pub struct LayoutPlan {
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) paginate: bool,
    pub(super) styles: Vec<Style>,
    pub(super) nodes: Vec<PlanNode>,
}

pub(super) enum PlanNode {
    Box(BoxPlan),
    Block(BlockPlan),
    Image(ImagePlan),
    Rule(RulePlan),
    Table(TablePlan),
}

pub(super) struct BlockMarkerPlan {
    pub(super) style: usize,
    pub(super) x: f64,
    pub(super) width: f64,
    pub(super) text: String,
}

pub(super) struct BlockPlan {
    pub(super) id: String,
    pub(super) tag: String,
    pub(super) style: usize,
    pub(super) x: f64,
    pub(super) width: f64,
    pub(super) line_height: f64,
    pub(super) plain: String,
    pub(super) nodes: Vec<InlineOut>,
    pub(super) marker: Option<BlockMarkerPlan>,
    pub(super) anchors: Vec<(String, usize)>,
    pub(super) hidden: bool,
    pub(super) keep_with_next: bool,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) break_inside: String,
    pub(super) orphans: u32,
    pub(super) widows: u32,
}

pub(super) struct BoxPlan {
    pub(super) x: f64,
    pub(super) width: f64,
    pub(super) content_x: f64,
    pub(super) content_width: f64,
    pub(super) margin_top: f64,
    pub(super) margin_bottom: f64,
    pub(super) border_top: f64,
    pub(super) padding_top: f64,
    pub(super) padding_bottom: f64,
    pub(super) border_bottom: f64,
    pub(super) explicit_height: Option<f64>,
    pub(super) min_height: Option<f64>,
    pub(super) max_height: Option<f64>,
    pub(super) style: Option<usize>,
    pub(super) hidden: bool,
    pub(super) anchors: Vec<String>,
    pub(super) children: Vec<PlanNode>,
    pub(super) empty: bool,
    pub(super) keep_with_next: bool,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) break_inside: String,
}

pub(super) struct ImagePlan {
    pub(super) id: String,
    pub(super) x: f64,
    pub(super) outer_width: f64,
    pub(super) draw_x: f64,
    pub(super) draw_y_offset: f64,
    pub(super) draw_height: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) src: String,
    pub(super) alt: String,
    pub(super) href: Option<String>,
    pub(super) margin_top: f64,
    pub(super) margin_bottom: f64,
    pub(super) style: usize,
    pub(super) decorated: bool,
    pub(super) hidden: bool,
    pub(super) anchors: Vec<String>,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) avoid: bool,
}

pub(super) struct RulePlan {
    pub(super) x: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) margin_top: f64,
    pub(super) margin_bottom: f64,
    pub(super) style: usize,
    pub(super) hidden: bool,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) avoid: bool,
}

pub(super) struct TablePlan {
    pub(super) x: f64,
    pub(super) width: f64,
    pub(super) content_x: f64,
    pub(super) content_width: f64,
    pub(super) margin_top: f64,
    pub(super) margin_bottom: f64,
    pub(super) border_top: f64,
    pub(super) padding_top: f64,
    pub(super) padding_bottom: f64,
    pub(super) border_bottom: f64,
    pub(super) style: usize,
    pub(super) decorated: bool,
    pub(super) hidden: bool,
    pub(super) anchors: Vec<String>,
    pub(super) break_before: String,
    pub(super) break_after: String,
    pub(super) avoid: bool,
    pub(super) rows: Vec<TableRowPlan>,
}

pub(super) struct TableRowPlan {
    pub(super) style: usize,
    pub(super) line_height: f64,
    pub(super) decorated: bool,
    pub(super) hidden: bool,
    pub(super) anchors: Vec<String>,
    pub(super) avoid: bool,
    pub(super) cells: Vec<TableCellPlan>,
}

pub(super) struct TableCellPlan {
    pub(super) anchors: Vec<String>,
    pub(super) x: f64,
    pub(super) width: f64,
    pub(super) content_x: f64,
    pub(super) content_width: f64,
    pub(super) border_top: f64,
    pub(super) padding_top: f64,
    pub(super) border_bottom: f64,
    pub(super) padding_bottom: f64,
    pub(super) explicit_height: f64,
    pub(super) style: usize,
    pub(super) decorated: bool,
    pub(super) hidden: bool,
    pub(super) children: Vec<PlanNode>,
}
