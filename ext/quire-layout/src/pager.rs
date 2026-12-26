use crate::richflow::types::Unit;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PageRange {
    pub start: f64,
    pub end: f64,
}

pub fn page_ranges(units: &[Unit], page_height: f64) -> Vec<PageRange> {
    let height = page_height.max(1.0);
    let filtered: Vec<&Unit> = units.iter().filter(|unit| unit.height > 0.001).collect();
    if filtered.is_empty() {
        return vec![PageRange {
            start: 0.0,
            end: 0.0,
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
                if !matches!(next.break_before.as_str(), "page" | "left" | "right") {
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
        pages.push(PageRange {
            start: first.y,
            end: last.y + last.height,
        });
        index = end;
    }
    pages
}
