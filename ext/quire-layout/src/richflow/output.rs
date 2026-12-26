use super::json::{inline_json, push_i64, push_json_string, push_num, style_json};
use super::types::{LayoutOutput, MeasureOutput};
use crate::split::Arena;

pub(super) fn serialize_output(layout: &LayoutOutput) -> String {
    let mut out = String::new();
    out.push_str("{\"rich\":true,\"ok\":true,\"width\":");
    push_num(&mut out, layout.width);
    out.push_str(",\"height\":");
    push_num(&mut out, layout.height);
    out.push_str(",\"styles\":[");
    for (index, style) in layout.styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style_json(style));
    }
    out.push_str("],\"blocks\":[");
    for (index, block) in layout.blocks.iter().enumerate() {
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
    for (index, box_out) in layout.boxes.iter().enumerate() {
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
    for (index, image) in layout.images.iter().enumerate() {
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
    for (index, (key, y)) in layout.anchors.iter().enumerate() {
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

pub(super) fn serialize_requests(output: &MeasureOutput) -> String {
    let mut out = String::new();
    out.push_str("{\"ok\":true,\"rich\":true,\"width\":");
    push_num(&mut out, output.width);
    out.push_str(",\"height\":");
    push_num(&mut out, output.height);
    out.push_str(",\"styles\":[");
    for (index, style) in output.styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style_json(style));
    }
    out.push_str("],\"requests\":[");
    for (index, request) in output.requests.iter().enumerate() {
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
    out
}
