use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

struct ArMember {
    header: [u8; 60],
    data: Vec<u8>,
    raw_name: String,
    name: String,
    old_offset: usize,
}

struct CoffLayout {
    opt_size: usize,
    sym_off: usize,
    num_syms: usize,
    str_off: usize,
}

fn parse_ar(data: &[u8]) -> Option<Vec<ArMember>> {
    if !data.starts_with(b"!<arch>\n") {
        return None;
    }
    let mut pos = 8usize;
    let mut members: Vec<ArMember> = Vec::new();
    while pos + 60 <= data.len() {
        let header: [u8; 60] = data[pos..pos + 60].try_into().ok()?;
        let size = std::str::from_utf8(&header[48..58]).ok()?.trim().parse::<usize>().ok()?;
        let start = pos + 60;
        let end = start.checked_add(size)?;
        if end > data.len() {
            return None;
        }
        let raw_name = String::from_utf8_lossy(&header[0..16]).trim().to_string();
        members.push(ArMember {
            header,
            data: data[start..end].to_vec(),
            raw_name: raw_name.clone(),
            name: raw_name,
            old_offset: pos,
        });
        pos = end + (size & 1);
    }
    let longnames = members
        .iter()
        .find(|m| m.raw_name == "//")
        .map(|m| m.data.clone())
        .unwrap_or_default();
    for m in &mut members {
        if let Some(rest) = m.raw_name.strip_prefix('/') {
            if let Ok(off) = rest.parse::<usize>() {
                if off < longnames.len() {
                    let slice = &longnames[off..];
                    let len = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
                    m.name = String::from_utf8_lossy(&slice[..len]).into_owned();
                }
            }
        }
    }
    Some(members)
}

fn parse_linker1(data: &[u8]) -> Option<(Vec<u32>, Vec<String>)> {
    if data.len() < 4 {
        return None;
    }
    let count = u32::from_be_bytes([data[0], data[1], data[2], data[3]]) as usize;
    let mut pos = 4usize;
    if pos.checked_add(count.checked_mul(4)?)? > data.len() {
        return None;
    }
    let mut offsets = Vec::with_capacity(count);
    for _ in 0..count {
        offsets.push(u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]));
        pos += 4;
    }
    let mut names = Vec::with_capacity(count);
    for _ in 0..count {
        let len = data[pos..].iter().position(|&b| b == 0)?;
        names.push(String::from_utf8_lossy(&data[pos..pos + len]).into_owned());
        pos += len + 1;
    }
    Some((offsets, names))
}

fn parse_linker2(data: &[u8]) -> Option<(Vec<u32>, Vec<u16>, Vec<String>)> {
    if data.len() < 8 {
        return None;
    }
    let count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    let mut pos = 4usize;
    if pos.checked_add(count.checked_mul(4)?)? > data.len() {
        return None;
    }
    let mut offsets = Vec::with_capacity(count);
    for _ in 0..count {
        offsets.push(u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]));
        pos += 4;
    }
    if pos + 4 > data.len() {
        return None;
    }
    let sym_count = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
    pos += 4;
    if pos.checked_add(sym_count.checked_mul(2)?)? > data.len() {
        return None;
    }
    let mut indices = Vec::with_capacity(sym_count);
    for _ in 0..sym_count {
        indices.push(u16::from_le_bytes([data[pos], data[pos + 1]]));
        pos += 2;
    }
    let mut names = Vec::with_capacity(sym_count);
    for _ in 0..sym_count {
        let len = data[pos..].iter().position(|&b| b == 0)?;
        names.push(String::from_utf8_lossy(&data[pos..pos + len]).into_owned());
        pos += len + 1;
    }
    Some((offsets, indices, names))
}

fn coff_layout(buf: &[u8]) -> Option<CoffLayout> {
    if buf.len() < 24 {
        return None;
    }
    let machine = u16::from_le_bytes([buf[0], buf[1]]);
    if !matches!(machine, 0x8664 | 0x014c | 0xaa64) {
        return None;
    }
    let opt_size = u16::from_le_bytes([buf[16], buf[17]]) as usize;
    let sym_off = u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]) as usize;
    let num_syms = u32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]) as usize;
    if sym_off == 0 || num_syms == 0 {
        return None;
    }
    let str_off = sym_off.checked_add(num_syms.checked_mul(18)?)?;
    if str_off.checked_add(4)? > buf.len() {
        return None;
    }
    Some(CoffLayout { opt_size, sym_off, num_syms, str_off })
}

fn coff_symbol_name(buf: &[u8], layout: &CoffLayout, off: usize) -> String {
    let name_field = &buf[off..off + 8];
    if name_field[0..4] == [0, 0, 0, 0] {
        let name_off = u32::from_le_bytes([name_field[4], name_field[5], name_field[6], name_field[7]]) as usize;
        let str_size = u32::from_le_bytes([
            buf[layout.str_off],
            buf[layout.str_off + 1],
            buf[layout.str_off + 2],
            buf[layout.str_off + 3],
        ]) as usize;
        let str_end = layout.str_off.saturating_add(str_size).min(buf.len());
        let start = layout.str_off.saturating_add(name_off);
        if start < str_end {
            let slice = &buf[start..str_end];
            let len = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
            String::from_utf8_lossy(&slice[..len]).into_owned()
        } else {
            String::new()
        }
    } else {
        let len = name_field.iter().position(|&b| b == 0).unwrap_or(8);
        String::from_utf8_lossy(&name_field[..len]).into_owned()
    }
}

fn collect_defined_symbols(buf: &[u8]) -> Vec<String> {
    let Some(layout) = coff_layout(buf) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut index = 0usize;
    while index < layout.num_syms {
        let off = layout.sym_off + index * 18;
        let aux = buf[off + 17] as usize;
        let section = u16::from_le_bytes([buf[off + 12], buf[off + 13]]);
        let class = buf[off + 16];
        if section != 0 && class == 2 {
            let name = coff_symbol_name(buf, &layout, off);
            if !name.is_empty() && !name.starts_with("legado_") {
                out.push(name);
            }
        }
        index += 1 + aux;
    }
    out
}

fn weaken_coff(buf: &mut [u8]) -> bool {
    let Some(layout) = coff_layout(buf) else {
        return false;
    };
    let mut changed = false;
    let mut index = 0usize;
    while index < layout.num_syms {
        let off = layout.sym_off + index * 18;
        let aux = buf[off + 17] as usize;
        let name = coff_symbol_name(buf, &layout, off);
        let section = u16::from_le_bytes([buf[off + 12], buf[off + 13]]);
        let class = buf[off + 16];
        if name == "rust_eh_personality" && section != 0 && class == 2 {
            buf[off + 8..off + 12].fill(0);
            buf[off + 12..off + 14].fill(0);
            buf[off + 14..off + 16].fill(0);
            let section_header = 20usize
                .saturating_add(layout.opt_size)
                .saturating_add((section as usize - 1) * 40);
            if section_header + 40 <= buf.len() {
                let chars = u32::from_le_bytes([
                    buf[section_header + 36],
                    buf[section_header + 37],
                    buf[section_header + 38],
                    buf[section_header + 39],
                ]) & !0x0000_1000;
                buf[section_header + 36..section_header + 40].copy_from_slice(&chars.to_le_bytes());
            }
            changed = true;
        }
        index += 1 + aux;
    }
    changed
}

fn rename_coff_symbols(buf: &mut Vec<u8>, rename: &std::collections::BTreeMap<String, String>) -> bool {
    let Some(layout) = coff_layout(buf) else {
        return false;
    };
    let mut edits: Vec<(usize, String)> = Vec::new();
    let mut index = 0usize;
    while index < layout.num_syms {
        let off = layout.sym_off + index * 18;
        let aux = buf[off + 17] as usize;
        let name = coff_symbol_name(buf, &layout, off);
        if let Some(new_name) = rename.get(&name) {
            edits.push((off, new_name.clone()));
        }
        index += 1 + aux;
    }
    if edits.is_empty() {
        return false;
    }
    let old_str_size = u32::from_le_bytes([
        buf[layout.str_off],
        buf[layout.str_off + 1],
        buf[layout.str_off + 2],
        buf[layout.str_off + 3],
    ]);
    let mut appended: Vec<u8> = Vec::new();
    for (off, new_name) in edits {
        let bytes = new_name.as_bytes();
        if bytes.len() <= 8 {
            buf[off..off + 8].fill(0);
            buf[off..off + bytes.len()].copy_from_slice(bytes);
        } else {
            let name_off = old_str_size + appended.len() as u32;
            buf[off..off + 8].fill(0);
            buf[off + 4..off + 8].copy_from_slice(&name_off.to_le_bytes());
            appended.extend_from_slice(bytes);
            appended.push(0);
        }
    }
    if !appended.is_empty() {
        let new_str_size = old_str_size + appended.len() as u32;
        buf[layout.str_off..layout.str_off + 4].copy_from_slice(&new_str_size.to_le_bytes());
        buf.extend_from_slice(&appended);
    }
    true
}

fn is_quickjs_member(name: &str) -> bool {
    ["-quickjs.o", "-libregexp.o", "-libunicode.o", "-cutils.o", "-libbf.o", "-dtoa.o"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
}

pub fn prepare(path: &Path) -> Result<(), String> {
    let data = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let mut members = parse_ar(&data).ok_or_else(|| format!("{} is not a valid ar archive", path.display()))?;
    let mut slash_indices = members
        .iter()
        .enumerate()
        .filter(|(_, m)| m.raw_name == "/")
        .map(|(i, _)| i);
    let m0_idx = slash_indices.next().ok_or("missing first linker member")?;
    let m1_idx = slash_indices.next().ok_or("missing second linker member")?;
    let (m0_offsets, m0_names) = parse_linker1(&members[m0_idx].data).ok_or("invalid first linker member")?;
    let (m1_offsets, m1_indices, m1_names) = parse_linker2(&members[m1_idx].data).ok_or("invalid second linker member")?;
    let mut rename: BTreeMap<String, String> = BTreeMap::new();
    for member in &members {
        if !is_quickjs_member(&member.name) || coff_layout(&member.data).is_none() {
            continue;
        }
        for symbol in collect_defined_symbols(&member.data) {
            rename.entry(symbol.clone()).or_insert_with(|| format!("legado_qjs_{symbol}"));
        }
    }
    for member in &mut members {
        if coff_layout(&member.data).is_none() {
            continue;
        }
        weaken_coff(&mut member.data);
        if !rename.is_empty() {
            rename_coff_symbols(&mut member.data, &rename);
        }
    }
    let renamed0: Vec<String> = m0_names
        .iter()
        .map(|name| rename.get(name).cloned().unwrap_or_else(|| name.clone()))
        .collect();
    let renamed1: Vec<String> = m1_names
        .iter()
        .map(|name| rename.get(name).cloned().unwrap_or_else(|| name.clone()))
        .collect();
    let new_m0_len = 4 + m0_offsets.len() * 4 + renamed0.iter().map(|n| n.len() + 1).sum::<usize>();
    let new_m1_len =
        4 + m1_offsets.len() * 4 + 4 + m1_indices.len() * 2 + renamed1.iter().map(|n| n.len() + 1).sum::<usize>();
    let mut sizes: Vec<usize> = members.iter().map(|m| m.data.len()).collect();
    sizes[m0_idx] = new_m0_len;
    sizes[m1_idx] = new_m1_len;
    let mut new_offsets: Vec<u32> = Vec::with_capacity(members.len());
    let mut pos = 8usize;
    for &size in &sizes {
        new_offsets.push(pos as u32);
        pos += 60 + size + (size & 1);
    }
    let mut old_to_new: BTreeMap<u32, u32> = BTreeMap::new();
    for (i, member) in members.iter().enumerate() {
        old_to_new.insert(member.old_offset as u32, new_offsets[i]);
    }
    let mut d0: Vec<u8> = Vec::with_capacity(new_m0_len);
    d0.extend_from_slice(&(m0_offsets.len() as u32).to_be_bytes());
    for &old in &m0_offsets {
        let mapped = *old_to_new.get(&old).unwrap_or(&old);
        d0.extend_from_slice(&mapped.to_be_bytes());
    }
    for name in &renamed0 {
        d0.extend_from_slice(name.as_bytes());
        d0.push(0);
    }
    let mut d1: Vec<u8> = Vec::with_capacity(new_m1_len);
    d1.extend_from_slice(&(m1_offsets.len() as u32).to_le_bytes());
    for &old in &m1_offsets {
        let mapped = *old_to_new.get(&old).unwrap_or(&old);
        d1.extend_from_slice(&mapped.to_le_bytes());
    }
    d1.extend_from_slice(&(m1_indices.len() as u32).to_le_bytes());
    for &index in &m1_indices {
        d1.extend_from_slice(&index.to_le_bytes());
    }
    for name in &renamed1 {
        d1.extend_from_slice(name.as_bytes());
        d1.push(0);
    }
    let mut out: Vec<u8> = Vec::with_capacity(pos);
    out.extend_from_slice(b"!<arch>\n");
    for (i, member) in members.iter().enumerate() {
        let member_data: &[u8] = if i == m0_idx {
            &d0
        } else if i == m1_idx {
            &d1
        } else {
            &member.data
        };
        let mut header = member.header;
        let size_field = format!("{:<10}", member_data.len());
        header[48..58].copy_from_slice(size_field.as_bytes());
        out.extend_from_slice(&header);
        out.extend_from_slice(member_data);
        if member_data.len() & 1 != 0 {
            out.push(b"\n"[0]);
        }
    }
    fs::write(path, &out).map_err(|e| format!("write {}: {e}", path.display()))
}
