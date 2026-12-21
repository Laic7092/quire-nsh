use std::collections::HashMap;

use serde_json::Value;

pub(super) struct MeasuredLine {
    pub y: f64,
    pub height: f64,
    pub start: usize,
    pub end: usize,
    pub text: String,
}

pub(super) struct MeasuredBlock {
    pub height: f64,
    pub lines: Vec<MeasuredLine>,
}

pub(super) fn parse_measurements(json: &str) -> HashMap<String, MeasuredBlock> {
    let mut out = HashMap::new();
    let Ok(value) = serde_json::from_str::<Value>(json) else {
        return out;
    };
    let Some(map) = value.as_object() else {
        return out;
    };
    for (id, block) in map {
        let Some(object) = block.as_object() else {
            continue;
        };
        let mut lines = Vec::new();
        if let Some(items) = object.get("lines").and_then(Value::as_array) {
            for item in items {
                let Some(tuple) = item.as_array() else {
                    continue;
                };
                let y = tuple.first().and_then(Value::as_f64).unwrap_or(0.0);
                let height = tuple.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                let start = tuple.get(2).and_then(Value::as_u64).unwrap_or(0) as usize;
                let end = tuple.get(3).and_then(Value::as_u64).unwrap_or(0) as usize;
                let text = tuple
                    .get(4)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                lines.push(MeasuredLine {
                    y,
                    height,
                    start,
                    end,
                    text,
                });
            }
        }
        let height = object
            .get("height")
            .and_then(Value::as_f64)
            .or_else(|| {
                lines
                    .iter()
                    .map(|line| line.y + line.height)
                    .fold(None, |acc, value| Some(acc.map_or(value, |old: f64| old.max(value))))
            })
            .unwrap_or(0.0);
        out.insert(
            id.clone(),
            MeasuredBlock {
                height,
                lines,
            },
        );
    }
    out
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::api;
    use serde_json::json;

    fn options(sheets: &[&str]) -> String {
        json!({
            "width": 320,
            "height": 240,
            "fontSize": 18,
            "lineHeight": 1.75,
            "paragraphSpacing": 0,
            "fontFamily": "book",
            "palette": {
                "foreground": "#1b1b1f",
                "background": "#ffffff",
                "accent": "#2563eb",
                "card": "#f6f6f7"
            },
            "sheets": sheets,
            "paginate": true,
            "highlights": [],
            "imageSizes": {}
        })
        .to_string()
    }

    fn measurements_for(requests: &Value, line_height: f64, lines_per_block: usize) -> String {
        let mut out = serde_json::Map::new();
        for request in requests["requests"].as_array().unwrap() {
            let id = request["id"].as_str().unwrap().to_string();
            let plain = request["plain"].as_str().unwrap();
            let units: Vec<u16> = plain.encode_utf16().collect();
            let count = lines_per_block.max(1);
            let mut lines = Vec::new();
            let mut start = 0usize;
            let mut rest = units.len();
            for index in 0..count {
                let chunk = if index + 1 == count {
                    rest
                } else {
                    (rest + (count - index) - 1) / (count - index)
                };
                let end = start + chunk;
                lines.push(json!([
                    index as f64 * line_height,
                    line_height,
                    start,
                    end,
                    ""
                ]));
                start = end;
                rest = rest.saturating_sub(chunk);
            }
            out.insert(
                id,
                json!({
                    "height": count as f64 * line_height,
                    "lines": lines
                }),
            );
        }
        Value::Object(out).to_string()
    }

    #[test]
    fn simple_layout_uses_native_line_measurements() {
        let opts = options(&["body{margin:0}p{margin:0}"]);
        let html = "<p>第一段正文。</p><p>第二段正文。</p>";
        let raw = api::measure_html(html, &opts);
        let requests: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(requests["rich"], json!(true));
        assert_eq!(requests["requests"].as_array().unwrap().len(), 2);
        let measured = measurements_for(&requests, 31.0, 2);
        let raw = api::layout_html_measured(html, &opts, &measured);
        let layout: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(layout["ok"], json!(true));
        assert_eq!(layout["blocks"].as_array().unwrap().len(), 2);
        assert_eq!(layout["blocks"][0]["height"].as_f64(), Some(62.0));
        assert_eq!(layout["blocks"][1]["height"].as_f64(), Some(62.0));
        assert!(layout["pages"].as_array().unwrap().len() > 0);
    }

    #[test]
    fn theme_and_highlight_fields_never_change_layout_input() {
        let opts = options(&["body{margin:0}p{margin:0}"]);
        let html = "<p><strong>同一段</strong>正文。</p>";
        let base = api::measure_html(html, &opts);
        let mut themed: Value = serde_json::from_str(&opts).unwrap();
        themed["palette"]["foreground"] = json!("#d7d3cc");
        themed["palette"]["background"] = json!("#131316");
        themed["highlights"] = json!(["同一段"]);
        let other = api::measure_html(html, &themed.to_string());
        assert_eq!(base, other);
    }

    #[test]
    fn rich_measure_requests_keep_inline_nodes_and_use_their_lines() {
        let opts = options(&["body{margin:0}p{margin:0}"]);
        let html = "<p>前 <strong>后</strong> <a href=\"#note\">链接</a></p>";
        let raw = api::measure_html(html, &opts);
        let requests: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(requests["rich"], json!(true));
        let list = requests["requests"].as_array().unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0]["nodes"].to_string().contains("\"href\":\"#note\""));
        let measured = measurements_for(&requests, 31.0, 1);
        let raw = api::layout_html_measured(html, &opts, &measured);
        let layout: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(layout["ok"], json!(true));
        assert_eq!(layout["blocks"].as_array().unwrap().len(), 1);
        assert_eq!(layout["blocks"][0]["height"].as_f64(), Some(31.0));
        assert_eq!(layout["blocks"][0]["lines"][0][2], json!(0));
    }

    fn measurements_for_counts(
        requests: &Value,
        line_height: f64,
        counts: &[usize],
    ) -> String {
        let mut out = serde_json::Map::new();
        for (index, request) in requests["requests"].as_array().unwrap().iter().enumerate() {
            let id = request["id"].as_str().unwrap().to_string();
            let plain = request["plain"].as_str().unwrap();
            let units = plain.encode_utf16().count();
            let count = counts.get(index).copied().unwrap_or(1).max(1);
            let mut lines = Vec::new();
            let mut start = 0usize;
            for line in 0..count {
                let end = if line + 1 == count {
                    units
                } else {
                    units * (line + 1) / count
                };
                lines.push(json!([
                    line as f64 * line_height,
                    line_height,
                    start,
                    end,
                    ""
                ]));
                start = end;
            }
            out.insert(
                id,
                json!({
                    "height": count as f64 * line_height,
                    "lines": lines
                }),
            );
        }
        Value::Object(out).to_string()
    }

    #[test]
    fn default_pagination_fills_pages_before_splitting_paragraphs() {
        let html = "<p>第一段</p><p>第二段</p>";
        let opts = options(&["body{margin:0}p{margin:0}"]);
        let requests: Value = serde_json::from_str(&api::measure_html(html, &opts)).unwrap();
        let measured = measurements_for_counts(&requests, 31.0, &[6, 2]);
        let raw = api::layout_html_measured(html, &opts, &measured);
        let layout: Value = serde_json::from_str(&raw).unwrap();
        let pages = layout["pages"].as_array().unwrap();
        let first_end = pages[0]["end"].as_f64().unwrap() - pages[0]["start"].as_f64().unwrap();
        assert!(first_end > 200.0, "first page should keep the fitting line: {first_end}");
        assert_eq!(pages.len(), 2);

        let strict = options(&["body{margin:0}p{margin:0}p{orphans:2;widows:2}"]);
        let requests: Value = serde_json::from_str(&api::measure_html(html, &strict)).unwrap();
        let measured = measurements_for_counts(&requests, 31.0, &[6, 2]);
        let raw = api::layout_html_measured(html, &strict, &measured);
        let layout: Value = serde_json::from_str(&raw).unwrap();
        let pages = layout["pages"].as_array().unwrap();
        let first_end = pages[0]["end"].as_f64().unwrap() - pages[0]["start"].as_f64().unwrap();
        assert!(first_end < 200.0, "author orphan rules should still move the line: {first_end}");
    }

    #[test]
    fn many_paragraphs_lay_out_in_monotonic_flow_order() {
        let opts = options(&["body{margin:0}p{margin:0}"]);
        let html = (0..120)
            .map(|index| format!("<p>长段落{index} 内容测试。</p>"))
            .collect::<String>();
        let raw = api::measure_html(&html, &opts);
        let requests: Value = serde_json::from_str(&raw).unwrap();
        let measured = measurements_for(&requests, 31.0, 1);
        let raw = api::layout_html_measured(&html, &opts, &measured);
        let layout: Value = serde_json::from_str(&raw).unwrap();
        let blocks = layout["blocks"].as_array().unwrap();
        assert_eq!(blocks.len(), 120);
        let mut last = -1.0;
        for block in blocks {
            let y = block["y"].as_f64().unwrap();
            assert!(y > last, "block y must increase: {y} after {last}");
            last = y;
        }
        let pages = layout["pages"].as_array().unwrap();
        assert!(!pages.is_empty());
        assert!(pages[0]["start"].as_f64().unwrap() < pages[pages.len() - 1]["start"].as_f64().unwrap());
    }

}
