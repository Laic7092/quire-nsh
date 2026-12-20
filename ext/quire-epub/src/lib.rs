//! Native file and ZIP access for large EPUBs.
//!
//! The JavaScript runtime only offers whole-file reads and writes with small
//! caps. This module lets the native build open an EPUB in place, read its ZIP
//! entries lazily, stream entries to disk and hash large source files without
//! loading them into memory.

use nsh_core::prelude::*;

#[native_module("quire-epub")]
fn native(registry: &mut Registry) {
    registry.module::<QuireEpub>();
}

/// Native file and archive operations used by the EPUB import pipeline.
#[module]
pub struct QuireEpub;

#[module]
impl QuireEpub {
    /// Whether random file and ZIP access is available on this platform.
    pub fn available() -> bool {
        imp::available()
    }

    /// Opens a ZIP archive at a local path and returns a temporary handle.
    pub fn open_archive(path: String) -> Result<i32, String> {
        imp::open_archive(path)
    }

    /// Closes an archive handle opened by `open_archive`.
    pub fn close_archive(handle: i32) {
        imp::close_archive(handle);
    }

    /// Returns the archive's entry names as a JSON string array.
    pub fn archive_names(handle: i32) -> Result<String, String> {
        imp::archive_names(handle)
    }

    /// Reads one UTF-8 text entry from an open archive.
    pub fn read_text(handle: i32, name: String) -> Result<String, String> {
        imp::read_text(handle, name)
    }

    /// Streams one archive entry to a local file.
    pub fn extract_entry(handle: i32, name: String, dest: String) -> Result<(), String> {
        imp::extract_entry(handle, name, dest)
    }

    /// Reads an image entry's intrinsic dimensions, as JSON `{width,height}` or `null`.
    pub fn image_size(handle: i32, name: String, mime: String) -> Result<String, String> {
        imp::image_size(handle, name, mime)
    }

    /// Writes a complete UTF-8 file without the key-value layer's size cap.
    pub fn write_text(path: String, text: String) -> Result<(), String> {
        imp::write_text(path, text)
    }

    /// Copies a local file in bounded chunks.
    pub fn copy_file(src: String, dest: String) -> Result<(), String> {
        imp::copy_file(src, dest)
    }

    /// Streams a file through SHA-256 and returns its lowercase hex digest.
    pub fn sha256_file(path: String) -> Result<String, String> {
        imp::sha256_file(path)
    }

    /// Writes a complete byte array to a local file.
    pub fn write_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
        imp::write_bytes(path, data)
    }

    /// Appends a byte array to a local file.
    pub fn append_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
        imp::append_bytes(path, data)
    }

    /// Reads a complete local UTF-8 text file.
    pub fn read_text_file(path: String) -> Result<String, String> {
        imp::read_text_file(path)
    }

    /// Removes a directory tree, ignoring a missing path.
    pub fn remove_dir(path: String) {
        imp::remove_dir(path);
    }

    /// Removes one file, ignoring a missing path.
    pub fn remove_file(path: String) {
        imp::remove_file(path);
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod imp {
    use std::collections::HashMap;
    use std::fs::{self, File};
    use std::io::{Read, Write};
    use std::path::Path;
    use std::sync::atomic::{AtomicI32, Ordering};
    use std::sync::{Mutex, OnceLock};

    use sha2::{Digest, Sha256};
    use zip::ZipArchive;

    static ARCHIVES: OnceLock<Mutex<HashMap<i32, ZipArchive<File>>>> = OnceLock::new();
    static NEXT: AtomicI32 = AtomicI32::new(1);

    pub fn available() -> bool {
        true
    }

    fn archives() -> &'static Mutex<HashMap<i32, ZipArchive<File>>> {
        ARCHIVES.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn open_archive(path: String) -> Result<i32, String> {
        let file = File::open(&path).map_err(|error| format!("{path}: {error}"))?;
        let archive = ZipArchive::new(file).map_err(|error| format!("ZIP: {error}"))?;
        let handle = NEXT.fetch_add(1, Ordering::Relaxed);
        archives()
            .lock()
            .map_err(|_| "archive lock poisoned".to_string())?
            .insert(handle, archive);
        Ok(handle)
    }

    pub fn close_archive(handle: i32) {
        if let Ok(mut map) = archives().lock() {
            map.remove(&handle);
        }
    }

    pub fn archive_names(handle: i32) -> Result<String, String> {
        let map = archives()
            .lock()
            .map_err(|_| "archive lock poisoned".to_string())?;
        let archive = map.get(&handle).ok_or_else(|| "archive closed".to_string())?;
        let names: Vec<&str> = (0..archive.len())
            .filter_map(|index| archive.name_for_index(index))
            .collect();
        serde_json::to_string(&names).map_err(|error| error.to_string())
    }

    pub fn read_text(handle: i32, name: String) -> Result<String, String> {
        const MAX_TEXT: u64 = 64 * 1024 * 1024;
        let mut map = archives()
            .lock()
            .map_err(|_| "archive lock poisoned".to_string())?;
        let archive = map
            .get_mut(&handle)
            .ok_or_else(|| "archive closed".to_string())?;
        let entry = archive
            .by_name(&name)
            .map_err(|error| format!("{name}: {error}"))?;
        let mut bytes = Vec::new();
        entry
            .take(MAX_TEXT + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("{name}: {error}"))?;
        if bytes.len() as u64 > MAX_TEXT {
            return Err(format!("{name}: chapter entry is too large"));
        }
        String::from_utf8(bytes).map_err(|error| format!("{name}: {error}"))
    }

    pub fn extract_entry(handle: i32, name: String, dest: String) -> Result<(), String> {
        let mut map = archives()
            .lock()
            .map_err(|_| "archive lock poisoned".to_string())?;
        let archive = map
            .get_mut(&handle)
            .ok_or_else(|| "archive closed".to_string())?;
        let mut entry = archive
            .by_name(&name)
            .map_err(|error| format!("{name}: {error}"))?;
        ensure_parent(&dest)?;
        let mut out = File::create(&dest).map_err(|error| format!("{dest}: {error}"))?;
        std::io::copy(&mut entry, &mut out).map_err(|error| format!("{dest}: {error}"))?;
        Ok(())
    }

    pub fn image_size(handle: i32, name: String, mime: String) -> Result<String, String> {
        let mut map = archives()
            .lock()
            .map_err(|_| "archive lock poisoned".to_string())?;
        let archive = map
            .get_mut(&handle)
            .ok_or_else(|| "archive closed".to_string())?;
        let entry = archive
            .by_name(&name)
            .map_err(|error| format!("{name}: {error}"))?;
        let mut bytes = Vec::new();
        entry
            .take(64 * 1024)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("{name}: {error}"))?;
        let dims = if mime.eq_ignore_ascii_case("image/svg+xml") {
            svg_dimensions(&bytes)
        } else {
            image_dimensions(&bytes, &mime)
        };
        serde_json::to_string(&dims.map(|(width, height)| {
            serde_json::json!({ "width": width, "height": height })
        }))
        .map_err(|error| error.to_string())
    }

    pub fn write_text(path: String, text: String) -> Result<(), String> {
        ensure_parent(&path)?;
        fs::write(&path, text.as_bytes()).map_err(|error| format!("{path}: {error}"))
    }

    pub fn write_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
        ensure_parent(&path)?;
        fs::write(&path, data).map_err(|error| format!("{path}: {error}"))
    }

    pub fn append_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
        ensure_parent(&path)?;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|error| format!("{path}: {error}"))?;
        file.write_all(&data).map_err(|error| format!("{path}: {error}"))
    }

    pub fn read_text_file(path: String) -> Result<String, String> {
        fs::read_to_string(&path).map_err(|error| format!("{path}: {error}"))
    }

    pub fn remove_dir(path: String) {
        let _ = fs::remove_dir_all(path);
    }

    pub fn remove_file(path: String) {
        let _ = fs::remove_file(path);
    }

    pub fn copy_file(src: String, dest: String) -> Result<(), String> {
        ensure_parent(&dest)?;
        let mut input = File::open(&src).map_err(|error| format!("{src}: {error}"))?;
        let mut output = File::create(&dest).map_err(|error| format!("{dest}: {error}"))?;
        std::io::copy(&mut input, &mut output)
            .map_err(|error| format!("{dest}: {error}"))?;
        output.flush().map_err(|error| format!("{dest}: {error}"))?;
        Ok(())
    }

    pub fn sha256_file(path: String) -> Result<String, String> {
        let mut file = File::open(&path).map_err(|error| format!("{path}: {error}"))?;
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|error| format!("{path}: {error}"))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        let digest = hasher.finalize();
        let mut out = String::with_capacity(64);
        for byte in digest {
            out.push_str(&format!("{byte:02x}"));
        }
        Ok(out)
    }

    fn ensure_parent(path: &str) -> Result<(), String> {
        if let Some(parent) = Path::new(path).parent() {
            fs::create_dir_all(parent).map_err(|error| format!("{path}: {error}"))?;
        }
        Ok(())
    }

    fn read_u16(bytes: &[u8], at: usize) -> Option<u16> {
        Some(u16::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]))
    }

    fn read_u32_be(bytes: &[u8], at: usize) -> Option<u32> {
        let b = bytes.get(at..at + 4)?;
        Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_u32_le(bytes: &[u8], at: usize) -> Option<u32> {
        let b = bytes.get(at..at + 4)?;
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn image_dimensions(bytes: &[u8], mime: &str) -> Option<(u32, u32)> {
        let m = mime.to_ascii_lowercase();
        if m == "image/png" && bytes.len() >= 24 {
            let width = read_u32_be(bytes, 16)?;
            let height = read_u32_be(bytes, 20)?;
            return (width > 0 && height > 0).then_some((width, height));
        }
        if m == "image/gif" && bytes.len() >= 10 {
            let width = read_u16(bytes, 6)? as u32;
            let height = read_u16(bytes, 8)? as u32;
            return (width > 0 && height > 0).then_some((width, height));
        }
        if m == "image/jpeg" {
            let mut i = 2usize;
            while i + 9 < bytes.len() {
                if bytes[i] != 0xff {
                    i += 1;
                    continue;
                }
                let marker = bytes[i + 1];
                if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
                    i += 2;
                    continue;
                }
                let length = ((bytes[i + 2] as usize) << 8) | bytes[i + 3] as usize;
                if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf)
                    && i + 8 < bytes.len()
                {
                    let height = ((bytes[i + 5] as u32) << 8) | bytes[i + 6] as u32;
                    let width = ((bytes[i + 7] as u32) << 8) | bytes[i + 8] as u32;
                    return (width > 0 && height > 0).then_some((width, height));
                }
                if length < 2 {
                    break;
                }
                i += 2 + length;
            }
            return None;
        }
        if m == "image/webp" && bytes.len() >= 30 {
            let chunk = &bytes[12..16];
            if chunk == b"VP8X" {
                let width = 1 + (bytes[24] as u32 | (bytes[25] as u32) << 8 | (bytes[26] as u32) << 16);
                let height = 1 + (bytes[27] as u32 | (bytes[28] as u32) << 8 | (bytes[29] as u32) << 16);
                return Some((width, height));
            }
            if chunk == b"VP8 " {
                let width = ((bytes[26] as u32) | (bytes[27] as u32) << 8) & 0x3fff;
                let height = ((bytes[28] as u32) | (bytes[29] as u32) << 8) & 0x3fff;
                return (width > 0 && height > 0).then_some((width, height));
            }
        }
        if m == "image/bmp" && bytes.len() >= 26 {
            let width = read_u32_le(bytes, 18)? as i32;
            let height = (read_u32_le(bytes, 22)? as i32).abs() as u32;
            let width = width.unsigned_abs();
            return (width > 0 && height > 0).then_some((width, height));
        }
        None
    }

    fn svg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
        let text = String::from_utf8_lossy(bytes);
        let start = text.find("<svg")?;
        let tag_end = text[start..].find('>')? + start + 1;
        let tag = &text[start..tag_end];
        let attr = |name: &str| -> Option<String> {
            let lower = tag.to_ascii_lowercase();
            let key = format!("{name}=");
            let at = lower.find(&key)? + key.len();
            let rest = &tag[at..];
            let quote = rest.chars().next()?;
            if quote == '"' || quote == '\'' {
                Some(rest[1..].split(quote).next()?.to_string())
            } else {
                Some(rest.split(|c: char| c.is_whitespace() || c == '>').next()?.to_string())
            }
        };
        let number = |value: Option<String>| -> Option<f32> {
            let raw = value?;
            let digits: String = raw
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            let n = digits.parse::<f32>().ok()?;
            (n.is_finite() && n > 0.0).then_some(n)
        };
        let mut width = number(attr("width"));
        let mut height = number(attr("height"));
        if width.is_none() || height.is_none() {
            if let Some(view_box) = attr("viewbox").or_else(|| attr("viewBox")) {
                let parts: Vec<f32> = view_box
                    .split(|c: char| c.is_whitespace() || c == ',')
                    .filter_map(|part| part.parse::<f32>().ok())
                    .collect();
                if parts.len() == 4 && parts[2] > 0.0 && parts[3] > 0.0 {
                    match (width, height) {
                        (None, None) => {
                            width = Some(parts[2]);
                            height = Some(parts[3]);
                        }
                        (None, Some(h)) => width = Some(h * parts[2] / parts[3]),
                        (Some(w), None) => height = Some(w * parts[3] / parts[2]),
                        _ => {}
                    }
                }
            }
        }
        Some((width?.round() as u32, height?.round() as u32))
    }

}

#[cfg(target_arch = "wasm32")]
mod imp {
    pub fn available() -> bool {
        false
    }
    pub fn open_archive(_path: String) -> Result<i32, String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn close_archive(_handle: i32) {}
    pub fn archive_names(_handle: i32) -> Result<String, String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn read_text(_handle: i32, _name: String) -> Result<String, String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn extract_entry(_handle: i32, _name: String, _dest: String) -> Result<(), String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn image_size(_handle: i32, _name: String, _mime: String) -> Result<String, String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn write_text(_path: String, _text: String) -> Result<(), String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn copy_file(_src: String, _dest: String) -> Result<(), String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn sha256_file(_path: String) -> Result<String, String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn write_bytes(_path: String, _data: Vec<u8>) -> Result<(), String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn append_bytes(_path: String, _data: Vec<u8>) -> Result<(), String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn read_text_file(_path: String) -> Result<String, String> {
        Err("native file access is unavailable on the web".to_string())
    }
    pub fn remove_dir(_path: String) {}
    pub fn remove_file(_path: String) {}
}
