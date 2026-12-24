const MAGIC: &[u8; 8] = b"QUIREB01";

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    let mut index = 0;
    while index < bytes.len() {
        let a = bytes[index] as u32;
        let b = if index + 1 < bytes.len() { bytes[index + 1] as u32 } else { 0 };
        let c = if index + 2 < bytes.len() { bytes[index + 2] as u32 } else { 0 };
        let value = (a << 16) | (b << 8) | c;
        out.push(TABLE[((value >> 18) & 63) as usize] as char);
        out.push(TABLE[((value >> 12) & 63) as usize] as char);
        out.push(if index + 1 < bytes.len() { TABLE[((value >> 6) & 63) as usize] as char } else { '=' });
        out.push(if index + 2 < bytes.len() { TABLE[(value & 63) as usize] as char } else { '=' });
        index += 3;
    }
    out
}

fn decode_base64(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let bytes = text.as_bytes();
    let value_of = |byte: u8| -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some((byte - b'A') as u32),
            b'a'..=b'z' => Some((byte - b'a' + 26) as u32),
            b'0'..=b'9' => Some((byte - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'=' {
            break;
        }
        let a = value_of(*bytes.get(index).unwrap()).ok_or_else(|| "云端文件损坏".to_string())?;
        let b = value_of(*bytes.get(index + 1).ok_or_else(|| "云端文件损坏".to_string())?)
            .ok_or_else(|| "云端文件损坏".to_string())?;
        let c = match bytes.get(index + 2) {
            Some(b'=') | None => None,
            Some(byte) => Some(value_of(*byte).ok_or_else(|| "云端文件损坏".to_string())?),
        };
        let d = match bytes.get(index + 3) {
            Some(b'=') | None => None,
            Some(byte) => Some(value_of(*byte).ok_or_else(|| "云端文件损坏".to_string())?),
        };
        out.push(((a << 2) | (b >> 4)) as u8);
        if let Some(c) = c {
            out.push(((b << 4) | (c >> 2)) as u8);
            if let Some(d) = d {
                out.push(((c << 6) | d) as u8);
            }
        }
        index += 4;
    }
    Ok(out)
}

pub fn pack_book(meta_json: &str, source: &[u8]) -> Vec<u8> {
    let envelope = serde_json::json!({
        "meta": meta_json,
        "source": encode_base64(source),
    });
    let body = serde_json::to_string(&envelope).unwrap_or_else(|_| "{}".to_string());
    let mut out = Vec::with_capacity(MAGIC.len() + body.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(body.as_bytes());
    out
}

pub fn unpack_book(blob: &[u8]) -> Result<(String, Vec<u8>), String> {
    if blob.len() < MAGIC.len() || &blob[..MAGIC.len()] != MAGIC {
        return Err("云端文件格式不对".to_string());
    }
    let body = std::str::from_utf8(&blob[MAGIC.len()..])
        .map_err(|_| "云端文件读不出来".to_string())?;
    let value: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| "云端文件读不出来".to_string())?;
    let meta = value
        .get("meta")
        .and_then(|item| item.as_str())
        .ok_or_else(|| "云端文件读不出来".to_string())?
        .to_string();
    let encoded = value
        .get("source")
        .and_then(|item| item.as_str())
        .ok_or_else(|| "云端文件读不出来".to_string())?;
    Ok((meta, decode_base64(encoded)?))
}
