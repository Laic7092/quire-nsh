use super::json::{inline_json, push_i64, push_json_string, push_num};
use super::layout::Builder;
use super::style::Settings;
use super::types::{BlockOut, FragmentOut, PageOut, Unit};
use crate::split::Arena;

pub(super) fn paginate_units(units: &[Unit], blocks: &[BlockOut], page_height: f64) -> Vec<PageOut> {
    let height = page_height.max(1.0);
    let filtered: Vec<&Unit> = units.iter().filter(|unit| unit.height > 0.001).collect();
    if filtered.is_empty() {
        return vec![PageOut {
            start: 0.0,
            end: 0.0,
            height,
            fragments: Vec::new(),
        }];
    }
    let eps = 0.01;
    let mut pages = Vec::new();
    let mut index = 0usize;
    while index < filtered.len() {
        let start = filtered[index].y;
        let limit = start + height;
        let mut end = index;
        while end < filtered.len() {
            let unit = filtered[end];
            if end > index {
                let prev = filtered[end - 1];
                if matches!(unit.break_before.as_str(), "page" | "left" | "right")
                    || prev.break_after == "page"
                    || prev.break_after == "left"
                    || prev.break_after == "right"
                {
                    break;
                }
            }
            if unit.y + unit.height > limit + eps {
                break;
            }
            end += 1;
        }
        if end == index {
            end = index + 1;
        }
        let mut changed = true;
        let mut guard = 0usize;
        while changed && guard < 2000 {
            changed = false;
            guard += 1;
            if end <= index {
                break;
            }
            let last = filtered[end - 1];
            if let Some(next) = filtered.get(end) {
                if !matches!(next.break_before.as_str(), "page" | "left" | "right")
                {
                    if let (Some(ng), Some(lg)) = (next.avoid_group, last.avoid_group) {
                        if ng == lg && end - index > 1 {
                            let mut group_start = end - 1;
                            while group_start > index
                                && filtered[group_start - 1].avoid_group == Some(ng)
                            {
                                group_start -= 1;
                            }
                            if group_start > index {
                                end = group_start;
                                changed = true;
                                continue;
                            }
                        }
                    }
                }
                if last.keep_with_next {
                    let block_id = last.block;
                    let mut block_start = end - 1;
                    while block_start > index
                        && filtered[block_start - 1].line
                        && filtered[block_start - 1].block == block_id
                    {
                        block_start -= 1;
                    }
                    if block_start > index {
                        end = block_start;
                        changed = true;
                        continue;
                    }
                }
                if last.line && next.line && last.block == next.block {
                    let mut block_start = end - 1;
                    while block_start > index
                        && filtered[block_start - 1].line
                        && filtered[block_start - 1].block == last.block
                    {
                        block_start -= 1;
                    }
                    let left_lines = end - block_start;
                    let starts_here = filtered[block_start].line_index == 0;
                    let remaining = last.line_count.saturating_sub(last.line_index + 1);
                    let orphans = last.orphans.max(1) as usize;
                    let widows = last.widows.max(1) as usize;
                    if starts_here && left_lines < orphans && end - index > 1 {
                        if block_start > index {
                            end = block_start;
                            changed = true;
                            continue;
                        } else if let Some(extra) = filtered.get(end) {
                            if extra.y + extra.height <= limit + eps {
                                end += 1;
                                changed = true;
                                continue;
                            }
                        }
                    } else if remaining < widows {
                        let need = widows - remaining;
                        let mut block_start = end - 1;
                        while block_start > index
                            && filtered[block_start - 1].line
                            && filtered[block_start - 1].block == last.block
                        {
                            block_start -= 1;
                        }
                        let lines_this_page = end - block_start;
                        if lines_this_page.saturating_sub(need) >= orphans {
                            end -= need;
                            changed = true;
                            continue;
                        } else if block_start > index {
                            end = block_start;
                            changed = true;
                            continue;
                        }
                    }
                }
            }
        }
        let first = filtered[index];
        let last = filtered[end - 1];
        let mut fragments: Vec<FragmentOut> = Vec::new();
        for unit in &filtered[index..end] {
            if !unit.line {
                continue;
            }
            let line_y = blocks
                .get(unit.block)
                .and_then(|block| block.lines.get(unit.line_index))
                .map(|line| line.y)
                .unwrap_or(0.0);
            if let Some(last_fragment) = fragments.last_mut() {
                if last_fragment.block == unit.block
                    && last_fragment.end_line == unit.line_index
                {
                    last_fragment.end_line = unit.line_index + 1;
                    last_fragment.end = unit.char_end;
                    continue;
                }
            }
            fragments.push(FragmentOut {
                block: unit.block,
                start_line: unit.line_index,
                end_line: unit.line_index + 1,
                start: unit.char_start,
                end: unit.char_end,
                line_y,
            });
        }
        pages.push(PageOut {
            start: first.y,
            end: last.y + last.height,
            height,
            fragments,
        });
        index = end;
    }
    pages
}

pub(super) fn serialize_output(
    settings: &Settings,
    builder: &Builder,
    width: f64,
    height: f64,
    pages: &[PageOut],
) -> String {
    let mut out = String::new();
    out.push_str("{\"rich\":true,\"ok\":true,\"width\":");
    push_num(&mut out, width);
    out.push_str(",\"height\":");
    push_num(&mut out, height);
    out.push_str(",\"styles\":[");
    for (index, style) in builder.styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style);
    }
    out.push_str("],\"blocks\":[");
    for (index, block) in builder.blocks.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_string(&mut out, &block.id);
        out.push_str(",\"tag\":");
        push_json_string(&mut out, &block.tag);
        out.push_str(",\"style\":");
        push_i64(&mut out, block.style as i64);
        out.push_str(",\"x\":");
        push_num(&mut out, block.x);
        out.push_str(",\"y\":");
        push_num(&mut out, block.y);
        out.push_str(",\"width\":");
        push_num(&mut out, block.width);
        out.push_str(",\"height\":");
        push_num(&mut out, block.height);
        out.push_str(",\"lineHeight\":");
        push_num(&mut out, block.line_height);
        out.push_str(",\"plain\":");
        push_json_string(&mut out, &block.plain);
        out.push_str(",\"nodes\":[");
        for (node_index, node) in block.nodes.iter().enumerate() {
            if node_index > 0 {
                out.push(',');
            }
            inline_json(node, &mut out);
        }
        out.push_str("],\"lines\":[");
        for (line_index, line) in block.lines.iter().enumerate() {
            if line_index > 0 {
                out.push(',');
            }
            out.push('[');
            push_num(&mut out, line.y);
            out.push(',');
            push_num(&mut out, line.height);
            out.push(',');
            push_i64(&mut out, line.start as i64);
            out.push(',');
            push_i64(&mut out, line.end as i64);
            out.push(',');
            push_json_string(&mut out, &line.text);
            out.push(']');
        }
        out.push_str("],\"marker\":");
        match &block.marker {
            Some(marker) => {
                out.push_str("{\"x\":");
                push_num(&mut out, marker.x);
                out.push_str(",\"y\":");
                push_num(&mut out, marker.y);
                out.push_str(",\"width\":");
                push_num(&mut out, marker.width);
                out.push_str(",\"text\":");
                push_json_string(&mut out, &marker.text);
                out.push_str(",\"style\":");
                push_i64(&mut out, marker.style as i64);
                out.push('}');
            }
            None => out.push_str("null"),
        }
        out.push_str(",\"hidden\":");
        out.push_str(if block.hidden { "true" } else { "false" });
        out.push_str(",\"keepWithNext\":");
        out.push_str(if block.keep_with_next { "true" } else { "false" });
        out.push_str(",\"breakBefore\":");
        push_json_string(&mut out, &block.break_before);
        out.push_str(",\"breakAfter\":");
        push_json_string(&mut out, &block.break_after);
        out.push_str(",\"breakInside\":");
        push_json_string(&mut out, &block.break_inside);
        out.push_str(",\"orphans\":");
        push_i64(&mut out, block.orphans as i64);
        out.push_str(",\"widows\":");
        push_i64(&mut out, block.widows as i64);
        out.push('}');
    }
    out.push_str("],\"boxes\":[");
    for (index, box_out) in builder.boxes.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"x\":");
        push_num(&mut out, box_out.x);
        out.push_str(",\"y\":");
        push_num(&mut out, box_out.y);
        out.push_str(",\"width\":");
        push_num(&mut out, box_out.width);
        out.push_str(",\"height\":");
        push_num(&mut out, box_out.height);
        out.push_str(",\"style\":");
        push_i64(&mut out, box_out.style as i64);
        out.push_str(",\"hidden\":");
        out.push_str(if box_out.hidden { "true" } else { "false" });
        out.push('}');
    }
    out.push_str("],\"images\":[");
    for (index, image) in builder.images.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_string(&mut out, &image.id);
        out.push_str(",\"x\":");
        push_num(&mut out, image.x);
        out.push_str(",\"y\":");
        push_num(&mut out, image.y);
        out.push_str(",\"width\":");
        push_num(&mut out, image.width);
        out.push_str(",\"height\":");
        push_num(&mut out, image.height);
        out.push_str(",\"src\":");
        push_json_string(&mut out, &image.src);
        out.push_str(",\"alt\":");
        push_json_string(&mut out, &image.alt);
        out.push_str(",\"href\":");
        match &image.href {
            Some(href) => push_json_string(&mut out, href),
            None => out.push_str("null"),
        }
        out.push_str(",\"style\":");
        push_i64(&mut out, image.style as i64);
        out.push_str(",\"hidden\":");
        out.push_str(if image.hidden { "true" } else { "false" });
        out.push('}');
    }
    out.push_str("],\"anchors\":[");
    for (index, (key, y)) in builder.anchors.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push('[');
        push_json_string(&mut out, key);
        out.push(',');
        push_num(&mut out, *y);
        out.push(']');
    }
    out.push(']');
    if settings.paginate {
        out.push_str(",\"pages\":[");
        for (page_index, page) in pages.iter().enumerate() {
            if page_index > 0 {
                out.push(',');
            }
            out.push_str("{\"start\":");
            push_num(&mut out, page.start);
            out.push_str(",\"end\":");
            push_num(&mut out, page.end);
            out.push_str(",\"height\":");
            push_num(&mut out, page.height);
            out.push_str(",\"fragments\":[");
            for (fragment_index, fragment) in page.fragments.iter().enumerate() {
                if fragment_index > 0 {
                    out.push(',');
                }
                out.push('[');
                push_i64(&mut out, fragment.block as i64);
                out.push(',');
                push_i64(&mut out, fragment.start_line as i64);
                out.push(',');
                push_i64(&mut out, fragment.end_line as i64);
                out.push(',');
                push_i64(&mut out, fragment.start as i64);
                out.push(',');
                push_i64(&mut out, fragment.end as i64);
                out.push(',');
                push_num(&mut out, fragment.line_y);
                out.push(']');
            }
            out.push_str("]}");
        }
        out.push(']');
    }
    out.push('}');
    out
}

pub(super) fn find_body(arena: &Arena) -> Option<usize> {
    fn find(arena: &Arena, node_id: usize) -> Option<usize> {
        let node = &arena.nodes[node_id];
        if node.is_text {
            return None;
        }
        if node.tag == "body" {
            return Some(node_id);
        }
        for child in &node.children {
            if let Some(found) = find(arena, *child) {
                return Some(found);
            }
        }
        None
    }
    find(arena, 0)
}

pub(super) fn serialize_requests(settings: &Settings, builder: &Builder, width: f64, height: f64) -> String {
    let mut out = String::new();
    out.push_str("{\"ok\":true,\"rich\":true,\"width\":");
    push_num(&mut out, width);
    out.push_str(",\"height\":");
    push_num(&mut out, height);
    out.push_str(",\"styles\":[");
    for (index, style) in builder.styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style);
    }
    out.push_str("],\"requests\":[");
    for (index, request) in builder.requests.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_string(&mut out, &request.id);
        out.push_str(",\"width\":");
        push_num(&mut out, request.width);
        out.push_str(",\"style\":");
        push_i64(&mut out, request.style as i64);
        out.push_str(",\"plain\":");
        push_json_string(&mut out, &request.plain);
        out.push_str(",\"nodes\":[");
        for (node_index, node) in request.nodes.iter().enumerate() {
            if node_index > 0 {
                out.push(',');
            }
            inline_json(node, &mut out);
        }
        out.push_str("]}");
    }
    out.push_str("]}");
    let _ = settings;
    out
}
