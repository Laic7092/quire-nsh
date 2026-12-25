use std::borrow::Cow;

use crate::split::{Arena, ArenaNode};

use super::style::get_attr;

#[derive(Clone)]
pub(super) enum Pseudo {
    FirstChild,
    LastChild,
    OnlyChild,
    FirstOfType,
    LastOfType,
    Empty,
    Root,
    Link,
    Not(Box<Selector>),
    Is(Vec<Selector>),
    NthChild(i32, i32),
    NthLastChild(i32, i32),
    NthOfType(i32, i32),
}

#[derive(Clone)]
pub(super) struct AttrTest {
    pub(super) name: String,
    pub(super) op: String,
    pub(super) value: String,
    pub(super) insensitive: bool,
}

#[derive(Clone, Default)]
pub(super) struct Compound {
    pub(super) tag: Option<String>,
    pub(super) id: Option<String>,
    pub(super) classes: Vec<String>,
    pub(super) attrs: Vec<AttrTest>,
    pub(super) pseudos: Vec<Pseudo>,
}

#[derive(Clone)]
pub(super) struct Selector {
    pub(super) compounds: Vec<Compound>,
    pub(super) combinators: Vec<char>,
    pub(super) specificity: u32,
    pub(super) pseudo_elem: Option<String>,
}

pub(super) fn split_top_level(text: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let mut quote = '\0';
    let mut chars = text.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if quote != '\0' {
            if ch == quote {
                quote = '\0';
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = ch,
            '(' => paren += 1,
            ')' => paren -= 1,
            '[' => bracket += 1,
            ']' => bracket -= 1,
            _ if ch == sep && paren == 0 && bracket == 0 => {
                out.push(text[start..i].to_string());
                start = i + ch.len_utf8();
            }
            _ => {}
        }
    }
    out.push(text[start..].to_string());
    out
}

pub(super) fn read_ident(text: &str, start: usize) -> Option<(String, usize)> {
    let mut i = start;
    for (offset, ch) in text[start..].char_indices() {
        let ok = ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '\\' || ch as u32 >= 0x80;
        if !ok {
            break;
        }
        i = start + offset + ch.len_utf8();
    }
    if i == start {
        None
    } else {
        Some((text[start..i].to_string(), i))
    }
}

pub(super) fn skip_space(text: &str, mut i: usize) -> usize {
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap();
        if ch.is_whitespace() {
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    i
}

pub(super) fn find_close_paren(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote = '\0';
    for (offset, ch) in text[open..].char_indices() {
        let i = open + offset;
        if quote != '\0' {
            if ch == quote {
                quote = '\0';
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = ch,
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

pub(super) fn parse_nth(text: &str) -> Option<(i32, i32)> {
    let compact: String = text.chars().filter(|ch| !ch.is_whitespace()).collect::<String>().to_ascii_lowercase();
    if compact == "odd" {
        return Some((2, 1));
    }
    if compact == "even" {
        return Some((2, 0));
    }
    if let Some((a_text, b_text)) = compact.split_once('n') {
        let a = if a_text.is_empty() || a_text == "+" {
            1
        } else if a_text == "-" {
            -1
        } else {
            a_text.parse::<i32>().ok()?
        };
        let b = if b_text.is_empty() {
            0
        } else {
            b_text.parse::<i32>().ok()?
        };
        return Some((a, b));
    }
    compact.parse::<i32>().ok().map(|b| (0, b))
}

pub(super) fn parse_compound(text: &str, start: usize) -> Option<(Compound, usize, Option<String>, u32)> {
    let mut i = start;
    let mut compound = Compound::default();
    let mut specificity = 0u32;
    let mut pseudo_elem: Option<String> = None;
    if text[i..].starts_with('*') {
        i += 1;
    } else if let Some((ident, next)) = read_ident(text, i) {
        compound.tag = Some(ident.to_ascii_lowercase());
        specificity += 1;
        i = next;
    }
    let mut consumed = i > start;
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap();
        match ch {
            '.' => {
                let (ident, next) = read_ident(text, i + 1)?;
                compound.classes.push(ident);
                specificity += 10;
                i = next;
                consumed = true;
            }
            '#' => {
                let (ident, next) = read_ident(text, i + 1)?;
                compound.id = Some(ident);
                specificity += 100;
                i = next;
                consumed = true;
            }
            '[' => {
                let close = text[i + 1..].find(']')? + i + 1;
                let inner = text[i + 1..close].trim();
                let mut op = "exists".to_string();
                let mut name_end = 0usize;
                for (offset, c) in inner.char_indices() {
                    if c == '=' || c == '~' || c == '|' || c == '^' || c == '$' || c == '*' {
                        break;
                    }
                    if !c.is_whitespace() {
                        name_end = offset + c.len_utf8();
                    }
                }
                let name = inner[..name_end].trim().to_ascii_lowercase();
                if name.is_empty() {
                    return None;
                }
                let rest = inner[name_end..].trim();
                let mut value = String::new();
                let mut insensitive = false;
                if !rest.is_empty() {
                    if rest.starts_with("~=") || rest.starts_with("|=") || rest.starts_with("^=") || rest.starts_with("$=") || rest.starts_with("*=") {
                        op = rest[..2].to_string();
                        value = rest[2..].trim().to_string();
                    } else if rest.starts_with('=') {
                        op = "=".to_string();
                        value = rest[1..].trim().to_string();
                    } else {
                        return None;
                    }
                    value = value.trim_end().to_string();
                    if value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\''))) {
                        value = value[1..value.len() - 1].to_string();
                    }
                    let lower = value.to_ascii_lowercase();
                    if lower.ends_with(" i") || lower.ends_with(" s") {
                        insensitive = lower.ends_with(" i");
                        value = value[..value.len() - 2].trim().to_string();
                    }
                }
                compound.attrs.push(AttrTest { name, op, value, insensitive });
                specificity += 10;
                i = close + 1;
                consumed = true;
            }
            ':' => {
                let double = text[i + 1..].starts_with(':');
                let mut at = i + if double { 2 } else { 1 };
                let (ident, next) = read_ident(text, at)?;
                let name = ident.to_ascii_lowercase();
                at = next;
                if double || matches!(name.as_str(), "before" | "after") {
                    if name == "before" || name == "after" {
                        pseudo_elem = Some(name);
                        i = at;
                        consumed = true;
                        continue;
                    }
                    return None;
                }
                match name.as_str() {
                    "first-child" => {
                        compound.pseudos.push(Pseudo::FirstChild);
                        specificity += 10;
                    }
                    "last-child" => {
                        compound.pseudos.push(Pseudo::LastChild);
                        specificity += 10;
                    }
                    "only-child" => {
                        compound.pseudos.push(Pseudo::OnlyChild);
                        specificity += 10;
                    }
                    "first-of-type" => {
                        compound.pseudos.push(Pseudo::FirstOfType);
                        specificity += 10;
                    }
                    "last-of-type" => {
                        compound.pseudos.push(Pseudo::LastOfType);
                        specificity += 10;
                    }
                    "empty" => {
                        compound.pseudos.push(Pseudo::Empty);
                        specificity += 10;
                    }
                    "root" => {
                        compound.pseudos.push(Pseudo::Root);
                        specificity += 10;
                    }
                    "link" | "any-link" => {
                        compound.pseudos.push(Pseudo::Link);
                        specificity += 10;
                    }
                    "not" | "is" | "where" => {
                        if text[at..].chars().next() != Some('(') {
                            return None;
                        }
                        let close = find_close_paren(text, at)?;
                        let inner_text = &text[at + 1..close];
                        let parts = split_top_level(inner_text, ',');
                        let mut inner = Vec::new();
                        let mut max_spec = 0u32;
                        for part in parts {
                            let trimmed = part.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let parsed = parse_selector(trimmed)?;
                            max_spec = max_spec.max(parsed.specificity);
                            inner.push(parsed);
                        }
                        if inner.is_empty() {
                            return None;
                        }
                        if name == "not" {
                            let one = inner.remove(0);
                            specificity += one.specificity;
                            compound.pseudos.push(Pseudo::Not(Box::new(one)));
                        } else if name == "is" {
                            specificity += max_spec;
                            compound.pseudos.push(Pseudo::Is(inner));
                        } else {
                            compound.pseudos.push(Pseudo::Is(inner));
                        }
                        at = close + 1;
                    }
                    "nth-child" | "nth-last-child" | "nth-of-type" | "nth-last-of-type" => {
                        if text[at..].chars().next() != Some('(') {
                            return None;
                        }
                        let close = find_close_paren(text, at)?;
                        let (a, b) = parse_nth(&text[at + 1..close])?;
                        let pseudo = match name.as_str() {
                            "nth-child" => Pseudo::NthChild(a, b),
                            "nth-last-child" => Pseudo::NthLastChild(a, b),
                            _ => Pseudo::NthOfType(a, b),
                        };
                        compound.pseudos.push(pseudo);
                        specificity += 10;
                        at = close + 1;
                    }
                    _ => return None,
                }
                i = at;
                consumed = true;
            }
            _ => break,
        }
    }
    if !consumed {
        return None;
    }
    Some((compound, i, pseudo_elem, specificity))
}

pub(super) fn parse_selector(raw: &str) -> Option<Selector> {
    let input = raw.trim();
    if input.is_empty() || input.len() > 4096 {
        return None;
    }
    let mut compounds = Vec::new();
    let mut combinators = Vec::new();
    let mut specificity = 0u32;
    let mut pseudo_elem = None;
    let mut i = 0usize;
    while i < input.len() {
        i = skip_space(input, i);
        if i >= input.len() {
            break;
        }
        if !compounds.is_empty() {
            let ch = input[i..].chars().next().unwrap();
            if matches!(ch, '>' | '+' | '~') {
                combinators.push(ch);
                i = skip_space(input, i + 1);
            } else {
                combinators.push(' ');
            }
        }
        let (compound, next, pseudo, spec) = parse_compound(input, i)?;
        if !compound.tag.is_some() && compound.id.is_none() && compound.classes.is_empty() && compound.attrs.is_empty() && compound.pseudos.is_empty() {
            return None;
        }
        compounds.push(compound);
        specificity += spec;
        if pseudo.is_some() {
            pseudo_elem = pseudo;
        }
        i = next;
        if i < input.len() {
            let ch = input[i..].chars().next().unwrap();
            if !(ch.is_whitespace() || matches!(ch, '>' | '+' | '~')) {
                return None;
            }
        }
    }
    if compounds.is_empty() || compounds.len() > 32 || combinators.len() + 1 != compounds.len() {
        return None;
    }
    Some(Selector { compounds, combinators, specificity, pseudo_elem })
}

pub(super) fn element_siblings<'a>(arena: &'a Arena, node_id: usize) -> Option<&'a [usize]> {
    let parent = arena.nodes[node_id].parent?;
    Some(&arena.nodes[parent].children)
}

pub(super) fn attribute_matches(node: &ArenaNode, test: &AttrTest) -> bool {
    let actual = match get_attr(&node.attrs, &test.name) {
        Some(value) => value,
        None => return false,
    };
    if test.op == "exists" {
        return true;
    }
    let left: Cow<'_, str> = if test.insensitive {
        Cow::Owned(actual.to_ascii_lowercase())
    } else {
        Cow::Borrowed(actual)
    };
    let right: Cow<'_, str> = if test.insensitive {
        Cow::Owned(test.value.to_ascii_lowercase())
    } else {
        Cow::Borrowed(test.value.as_str())
    };
    let left = left.as_ref();
    let right = right.as_ref();
    match test.op.as_str() {
        "=" => left == right,
        "~=" => left.split_whitespace().any(|part| part == right),
        "|=" => {
            left == right
                || (left.len() > right.len()
                    && left.starts_with(right)
                    && left.as_bytes()[right.len()] == b'-')
        }
        "^=" => !right.is_empty() && left.starts_with(right),
        "$=" => !right.is_empty() && left.ends_with(right),
        "*=" => !right.is_empty() && left.contains(right),
        _ => false,
    }
}

pub(super) fn matches_pseudo(arena: &Arena, node_id: usize, pseudo: &Pseudo) -> bool {
    let node = &arena.nodes[node_id];
    match pseudo {
        Pseudo::Root => node.parent.map(|p| arena.nodes[p].tag == "#document").unwrap_or(true),
        Pseudo::Empty => node.children.iter().all(|child| {
            let child_node = &arena.nodes[*child];
            child_node.is_text && child_node.text.trim().is_empty()
        }),
        Pseudo::Link => {
            node.tag == "a" && get_attr(&node.attrs, "href").is_some()
        }
        Pseudo::Not(selector) => !matches_selector(arena, node_id, selector, true),
        Pseudo::Is(list) => list.iter().any(|selector| matches_selector(arena, node_id, selector, true)),
        Pseudo::FirstChild | Pseudo::LastChild | Pseudo::OnlyChild | Pseudo::NthChild(_, _) | Pseudo::NthLastChild(_, _) => {
            let Some(siblings) = element_siblings(arena, node_id) else {
                return false;
            };
            let elements: Vec<usize> = siblings
                .iter()
                .copied()
                .filter(|id| !arena.nodes[*id].is_text)
                .collect();
            let Some(pos) = elements.iter().position(|id| *id == node_id) else {
                return false;
            };
            let len = elements.len();
            match pseudo {
                Pseudo::FirstChild => pos == 0,
                Pseudo::LastChild => pos + 1 == len,
                Pseudo::OnlyChild => len == 1,
                Pseudo::NthChild(a, b) => nth_matches(pos as i32 + 1, *a, *b),
                Pseudo::NthLastChild(a, b) => nth_matches((len - pos) as i32, *a, *b),
                _ => false,
            }
        }
        Pseudo::FirstOfType | Pseudo::LastOfType | Pseudo::NthOfType(_, _) => {
            let Some(siblings) = element_siblings(arena, node_id) else {
                return false;
            };
            let elements: Vec<usize> = siblings
                .iter()
                .copied()
                .filter(|id| !arena.nodes[*id].is_text && arena.nodes[*id].tag == node.tag)
                .collect();
            let Some(pos) = elements.iter().position(|id| *id == node_id) else {
                return false;
            };
            match pseudo {
                Pseudo::FirstOfType => pos == 0,
                Pseudo::LastOfType => pos + 1 == elements.len(),
                Pseudo::NthOfType(a, b) => nth_matches(pos as i32 + 1, *a, *b),
                _ => false,
            }
        }
    }
}

pub(super) fn nth_matches(index: i32, a: i32, b: i32) -> bool {
    if a == 0 {
        index == b
    } else {
        let diff = index - b;
        diff % a == 0 && diff / a >= 0
    }
}

pub(super) fn matches_compound(arena: &Arena, node_id: usize, compound: &Compound) -> bool {
    let node = &arena.nodes[node_id];
    if node.is_text {
        return false;
    }
    if let Some(tag) = &compound.tag {
        if &node.tag != tag {
            return false;
        }
    }
    if let Some(id) = &compound.id {
        if get_attr(&node.attrs, "id") != Some(id.as_str()) {
            return false;
        }
    }
    if !compound.classes.is_empty() {
        let classes = get_attr(&node.attrs, "class").unwrap_or("");
        for class in &compound.classes {
            if !classes.split_whitespace().any(|name| name == class) {
                return false;
            }
        }
    }
    for attr in &compound.attrs {
        if !attribute_matches(node, attr) {
            return false;
        }
    }
    for pseudo in &compound.pseudos {
        if !matches_pseudo(arena, node_id, pseudo) {
            return false;
        }
    }
    true
}

pub(super) fn matches_at(arena: &Arena, node_id: usize, selector: &Selector, index: usize) -> bool {
    if !matches_compound(arena, node_id, &selector.compounds[index]) {
        return false;
    }
    if index == 0 {
        return true;
    }
    let combinator = selector.combinators[index - 1];
    match combinator {
        '>' => {
            let Some(parent) = arena.nodes[node_id].parent else {
                return false;
            };
            !arena.nodes[parent].is_text && matches_at(arena, parent, selector, index - 1)
        }
        ' ' => {
            let mut cursor = arena.nodes[node_id].parent;
            while let Some(parent) = cursor {
                if !arena.nodes[parent].is_text && matches_at(arena, parent, selector, index - 1) {
                    return true;
                }
                cursor = arena.nodes[parent].parent;
            }
            false
        }
        '+' | '~' => {
            let Some(siblings) = element_siblings(arena, node_id) else {
                return false;
            };
            let Some(pos) = siblings.iter().position(|id| *id == node_id) else {
                return false;
            };
            if combinator == '+' {
                let mut cursor = pos;
                while cursor > 0 {
                    cursor -= 1;
                    let id = siblings[cursor];
                    if !arena.nodes[id].is_text {
                        return matches_at(arena, id, selector, index - 1);
                    }
                }
                false
            } else {
                let mut cursor = pos;
                while cursor > 0 {
                    cursor -= 1;
                    let id = siblings[cursor];
                    if !arena.nodes[id].is_text && matches_at(arena, id, selector, index - 1) {
                        return true;
                    }
                }
                false
            }
        }
        _ => false,
    }
}

pub(super) fn matches_selector(arena: &Arena, node_id: usize, selector: &Selector, include_pseudo: bool) -> bool {
    if arena.nodes[node_id].is_text {
        return false;
    }
    if selector.pseudo_elem.is_some() && !include_pseudo {
        return false;
    }
    if let Some(last) = selector.compounds.last() {
        matches_at(arena, node_id, selector, selector.compounds.len() - 1) && !last.classes.is_empty() || matches_at(arena, node_id, selector, selector.compounds.len() - 1)
    } else {
        false
    }
}

pub(super) fn selector_matches_element(arena: &Arena, node_id: usize, selector: &Selector, pseudo: Option<&str>) -> Option<u32> {
    let sel_pseudo = selector.pseudo_elem.as_deref();
    if sel_pseudo != pseudo {
        return None;
    }
    if matches_at(arena, node_id, selector, selector.compounds.len() - 1) {
        Some(selector.specificity)
    } else {
        None
    }
}

